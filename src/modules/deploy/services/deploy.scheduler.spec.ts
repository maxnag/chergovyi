import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deployTargetFixture } from '../../../../test/fixtures/deploy-target.fixture.js';
import { incidentFixture } from '../../../../test/fixtures/incident.fixture.js';
import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { LimitsService } from '../../limits/services/limits.service.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import type { IReleaseTag } from '../interfaces/release-tag.interface.js';
import type { IDeployRecord } from '../schemas/deploy-record.schema.js';
import { DeployTicketsService } from './deploy-tickets.service.js';
import { DeployRunner } from './deploy.runner.js';
import { DeployScheduler } from './deploy.scheduler.js';
import { DeploysStore } from './deploys.store.js';
import { ProjectCopyService } from './project-copy.service.js';

/**
 * Commits of the fictional releases and of a commit outside them
 *
 * @type {Readonly<Record<string, string>>}
 */
const COMMITS = { v120: '2'.repeat(40), v130: '3'.repeat(40), other: '9'.repeat(40) } as const;

/**
 * Releases on the base: v1.3.0 made on the 3rd, v1.2.0 on the 2nd, newest first
 *
 * @type {readonly IReleaseTag[]}
 */
const TAGS: readonly IReleaseTag[] = [
  { tag: 'v1.3.0', version: '1.3.0', commit: COMMITS.v130, committedAt: '2026-01-03T10:00:00.000Z' },
  { tag: 'v1.2.0', version: '1.2.0', commit: COMMITS.v120, committedAt: '2026-01-02T10:00:00.000Z' }
];

/**
 * 15 minutes — the start phase of the spec
 *
 * @type {number}
 */
const WATCH_MS = 900_000;

/**
 * Text of a manifest of the fictional package of the database
 *
 * @param {string} version
 * @param {string} pg Version of its dependency
 *
 * @returns {string}
 */
function manifestOf(version: string, pg = '8.0.0'): string {
  return `${JSON.stringify({ name: '@shop/db', version, dependencies: { pg } }, null, 2)}\n`;
}

/**
 * The reason of a refused v1.3.0 over the folder
 *
 * @param {string} folder How the version in the folder is named
 * @param {string} files
 *
 * @returns {string}
 */
function refusalOf(folder: string, files: string): string {
  return `merged, but v1.3.0 is not deployed by itself: compared with ${folder} in the folder, it changes files of fix.ownerPaths, such as migrations: ${files}`;
}

/**
 * An incident of the target with a ticket and a fix
 *
 * @param {string} fingerprint
 * @param {Partial<NonNullable<IIncident['fix']>>} fix
 *
 * @returns {IIncident}
 */
function withFix(fingerprint: string, fix: Partial<NonNullable<IIncident['fix']>>): IIncident {
  return incidentFixture({
    fingerprint,
    ticketId: `SHOP-${fingerprint}`,
    fix: { status: 'merged' as never, attempts: 1, startedAt: '2026-01-01T10:00:00.000Z', mergedAt: '2026-01-03T09:00:00.000Z', ...fix }
  });
}

/**
 * A deployment of v1.3.0 over v1.2.0
 *
 * @param {Partial<IDeployRecord>} changes
 *
 * @returns {IDeployRecord}
 */
function recordOf(changes: Partial<IDeployRecord> = {}): IDeployRecord {
  return {
    targetName: 'shop',
    status: 'starting' as never,
    version: '1.3.0',
    tag: 'v1.3.0',
    commit: COMMITS.v130,
    previousVersion: '1.2.0',
    previousRef: 'v1.2.0',
    fingerprints: ['f1'],
    startedAt: '2026-01-04T10:00:00.000Z',
    healthyAt: '2026-01-04T10:05:00.000Z',
    stopped: false,
    ...changes
  };
}

describe('DeployScheduler (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: DeployScheduler;
  let stateDir: string;
  let incidentsStore: IncidentsStore;
  let deploysStore: DeploysStore;
  let deployRunner: DeepMocked<DeployRunner>;
  let deployTicketsService: DeepMocked<DeployTicketsService>;
  let projectCopyService: DeepMocked<ProjectCopyService>;
  let healthChecker: DeepMocked<HealthChecker>;
  let limitsService: DeepMocked<LimitsService>;
  const target = deployTargetFixture();

  /**
   * Put incidents and a deployment into the journals before the stores read them
   *
   * @param {readonly IIncident[]} incidents
   * @param {IDeployRecord} record
   *
   * @returns {Promise<void>}
   */
  async function journals(incidents: readonly IIncident[], record?: IDeployRecord): Promise<void> {
    await writeFile(join(stateDir, 'incidents.json'), JSON.stringify({ incidents }));
    await writeFile(join(stateDir, 'deploys.json'), JSON.stringify({ deploys: record ? [record] : [] }));
  }

  /**
   * One step of the target, waited for as a shutdown would
   *
   * @param {ITarget} subject
   *
   * @returns {Promise<void>}
   */
  async function step(subject = target): Promise<void> {
    subjectUnderTest.startNext([subject]);
    await subjectUnderTest.onApplicationShutdown();
  }

  /**
   * The fix of an incident in the journal
   *
   * @param {string} fingerprint
   *
   * @returns {Promise<IIncident['fix']>}
   */
  async function fixOf(fingerprint: string): Promise<IIncident['fix']> {
    return (await incidentsStore.findOne(fingerprint))?.fix;
  }

  /**
   * The refs the runner put into the folder, in order
   *
   * @returns {string[]}
   */
  function deployedRefs(): string[] {
    return deployRunner.processVersion.mock.calls.map(([, ref]) => ref);
  }

  beforeEach(async () => {
    stateDir = await temporaryFolder('deploy-state');
    await journals([]);
    deployRunner = createMock<DeployRunner>();
    deployRunner.processVersion.mockResolvedValue({ ok: true });
    deployTicketsService = createMock<DeployTicketsService>();
    projectCopyService = createMock<ProjectCopyService>();
    projectCopyService.findReleaseTags.mockResolvedValue([...TAGS]);
    projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.v120 });
    projectCopyService.findCommit.mockImplementation(async (_target, ref) =>
      Promise.resolve(ref === 'v1.2.0' ? COMMITS.v120 : COMMITS.v130)
    );
    projectCopyService.findChangedFiles.mockResolvedValue(['src/order.service.ts']);
    projectCopyService.isDirty.mockResolvedValue(false);
    healthChecker = createMock<HealthChecker>();
    healthChecker.check.mockResolvedValue({ ok: true });
    limitsService = createMock<LimitsService>();
    limitsService.isPaused.mockResolvedValue(false);

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(
      configByKey({ CHERGOVYI_STATE_DIR: stateDir, HEALTH_FAILURES_TO_ALERT: 2, DEPLOY_START_WATCH_MS: WATCH_MS })
    );
    moduleFixture = await Test.createTestingModule({
      providers: [
        DeployScheduler,
        DeploysStore,
        IncidentsStore,
        { provide: DeployRunner, useValue: deployRunner },
        { provide: DeployTicketsService, useValue: deployTicketsService },
        { provide: ProjectCopyService, useValue: projectCopyService },
        { provide: HealthChecker, useValue: healthChecker },
        { provide: LimitsService, useValue: limitsService },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(DeployScheduler);
    incidentsStore = moduleFixture.get(IncidentsStore);
    deploysStore = moduleFixture.get(DeploysStore);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('what starts a deployment', () => {
    it('should not even fetch without a merged fix', async () => {
      await journals([
        withFix('f1', { status: 'pull_request' as never }),
        withFix('f2', { status: 'merged' as never, mergedAt: undefined })
      ]);

      await step();

      expect(projectCopyService.fetchTags).not.toHaveBeenCalled();
    });

    it('should not fetch for a fix that waits for the owner before its merge', async () => {
      await journals([withFix('f1', { status: 'needs_owner' as never, mergedAt: undefined })]);

      await step();

      expect(projectCopyService.fetchTags).not.toHaveBeenCalled();
    });

    it('should leave alone a target without deploy', async () => {
      await journals([withFix('f1', {})]);

      await step(targetFixture());

      expect(projectCopyService.fetchTags).not.toHaveBeenCalled();
    });

    it('should wait while no release carries the merged fix', async () => {
      await journals([withFix('f1', { mergedAt: '2026-01-03T10:00:00.001Z' })]);

      await step();

      expect(projectCopyService.fetchTags).toHaveBeenCalledWith(target);
      expect(deployRunner.processVersion).not.toHaveBeenCalled();
      expect(await deploysStore.findOne('shop')).toBeUndefined();
      expect((await fixOf('f1'))?.status).toBe('merged');
    });

    it('should start no deployment under the pause file or while deployments of the target are stopped', async () => {
      await journals([withFix('f1', {})], recordOf({ status: 'rolled_back' as never, stopped: true }));

      await step();

      limitsService.isPaused.mockResolvedValue(true);
      await deploysStore.update('shop', { stopped: false });
      await step();

      expect(projectCopyService.fetchTags).not.toHaveBeenCalled();
    });
  });

  describe('a deployment', () => {
    it('should deploy the newest release with the fix, start its phase and move the ticket to Staging', async () => {
      await journals([withFix('f1', {})]);

      await step();

      expect(deployedRefs()).toEqual(['v1.3.0']);
      expect(await deploysStore.findOne('shop')).toMatchObject({
        status: 'starting',
        version: '1.3.0',
        tag: 'v1.3.0',
        commit: COMMITS.v130,
        previousVersion: '1.2.0',
        previousRef: 'v1.2.0',
        fingerprints: ['f1'],
        stopped: false
      });
      expect(await fixOf('f1')).toMatchObject({ status: 'deployed', deployedVersion: '1.3.0' });
      expect(deployTicketsService.reportStarted).toHaveBeenCalledWith(target, expect.objectContaining({ status: 'starting' }), [
        expect.objectContaining({ ticketId: 'SHOP-f1' })
      ]);
      expect(projectCopyService.stash).not.toHaveBeenCalled();
    });

    it('should carry only the fixes merged before the release; a later one waits for the next', async () => {
      await journals([withFix('f1', {}), withFix('f2', { mergedAt: '2026-01-03T11:00:00.000Z' })]);

      await step();

      expect((await deploysStore.findOne('shop'))?.fingerprints).toEqual(['f1']);
      expect((await fixOf('f2'))?.status).toBe('merged');
    });

    it('should compare the version in the folder with the release, both ways', async () => {
      await journals([withFix('f1', {})]);

      await step();

      expect(projectCopyService.findChangedFiles).toHaveBeenCalledWith(target, COMMITS.v120, COMMITS.v130);
    });

    it('should stash the changes of the folder with the release and the branch it stood on', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.isDirty.mockResolvedValue(true);
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.v120, branch: 'feature/cart' });

      await step();

      expect(projectCopyService.stash).toHaveBeenCalledWith(target, 'chergovyi: before v1.3.0 (feature/cart)');
      expect((await deploysStore.findOne('shop'))?.stash).toEqual({
        message: 'chergovyi: before v1.3.0 (feature/cart)',
        branch: 'feature/cart'
      });
      expect(deployedRefs()).toEqual(['v1.3.0']);
    });

    it('should name a detached folder by twelve characters of its commit', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.isDirty.mockResolvedValue(true);

      await step();

      expect(projectCopyService.stash).toHaveBeenCalledWith(target, 'chergovyi: before v1.3.0 (222222222222)');
    });

    it('should roll back to the newest older release when the folder stood on no release', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.other, branch: 'feature/cart' });

      await step();

      const record = await deploysStore.findOne('shop');

      expect(record?.previousVersion).toBeUndefined();
      expect(record?.previousRef).toBe('v1.2.0');
    });

    it('should roll back to the commit of the folder when no release is older', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findReleaseTags.mockResolvedValue([TAGS[0] as IReleaseTag]);
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.other });

      await step();

      expect((await deploysStore.findOne('shop'))?.previousRef).toBe(COMMITS.other);
    });

    it('should verify the fixes without a deployment when production already runs the release or a newer one', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.v130 });

      await step();

      expect(deployRunner.processVersion).not.toHaveBeenCalled();
      expect(await fixOf('f1')).toMatchObject({ status: 'verified', deployedVersion: '1.3.0' });
      expect(deployTicketsService.reportAlreadyRunning).toHaveBeenCalledWith(target, 'v1.3.0', 'v1.3.0', [
        expect.objectContaining({ ticketId: 'SHOP-f1' })
      ]);
    });
  });

  describe('a release that waits for the owner', () => {
    it('should refuse a release that changes a migration', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findChangedFiles.mockResolvedValue(['src/migrations/0007-total.ts']);

      await step();

      expect(deployRunner.processVersion).not.toHaveBeenCalled();
      expect(await fixOf('f1')).toMatchObject({ status: 'needs_owner', reason: refusalOf('v1.2.0', 'src/migrations/0007-total.ts') });
      expect(deployTicketsService.askOwner).toHaveBeenCalledWith(
        target,
        [expect.objectContaining({ ticketId: 'SHOP-f1' })],
        refusalOf('v1.2.0', 'src/migrations/0007-total.ts')
      );
      expect(await deploysStore.findOne('shop')).toBeUndefined();
    });

    it('should refuse a new lock only when the target has no install command', async () => {
      const withoutInstall = deployTargetFixture({ install: [] });

      await journals([withFix('f1', {})]);
      projectCopyService.findChangedFiles.mockResolvedValue(['pnpm-lock.yaml']);

      await step(withoutInstall);

      expect((await fixOf('f1'))?.status).toBe('needs_owner');
      expect(deployRunner.processVersion).not.toHaveBeenCalled();
    });

    it('should deploy a new lock when the target installs', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findChangedFiles.mockResolvedValue(['pnpm-lock.yaml']);

      await step();

      expect(deployedRefs()).toEqual(['v1.3.0']);
    });

    it('should refuse when the changes of the folder cannot be stashed', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.isDirty.mockResolvedValue(true);
      projectCopyService.stash.mockRejectedValue(new Error('git stash ended with code 1: a merge is in progress'));

      await step();

      expect(deployRunner.processVersion).not.toHaveBeenCalled();
      expect((await fixOf('f1'))?.reason).toBe(
        'merged, but v1.3.0 is not deployed by itself: the changes of the folder could not be stashed: git stash ended with code 1: a merge is in progress'
      );
    });
  });

  describe('a manifest that changes only its version', () => {
    const withDatabase: ITarget = {
      ...target,
      fix: { ...(target.fix as NonNullable<ITarget['fix']>), ownerPaths: ['packages/db/**'] }
    };

    beforeEach(() => {
      projectCopyService.readFileAt.mockImplementation(async (_target, commit) =>
        Promise.resolve(commit === COMMITS.v130 ? manifestOf('1.3.0') : manifestOf('1.2.0'))
      );
    });

    it('should deploy a release whose manifest under fix.ownerPaths changes only its version', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findChangedFiles.mockResolvedValue(['packages/db/package.json', 'src/order.service.ts']);

      await step(withDatabase);

      expect(deployedRefs()).toEqual(['v1.3.0']);
      expect(projectCopyService.readFileAt.mock.calls.map(([, commit, path]) => [commit, path])).toEqual([
        [COMMITS.v120, 'packages/db/package.json'],
        [COMMITS.v130, 'packages/db/package.json']
      ]);
      expect(deployTicketsService.askOwner).not.toHaveBeenCalled();
    });

    it('should refuse a manifest under fix.ownerPaths with another change, naming the branch of the folder', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.other, branch: 'fix/shop-1' });
      projectCopyService.findChangedFiles.mockResolvedValue(['packages/db/package.json']);
      projectCopyService.readFileAt.mockImplementation(async (_target, commit) =>
        Promise.resolve(commit === COMMITS.v130 ? manifestOf('1.3.0', '9.0.0') : manifestOf('1.2.0'))
      );

      await step(withDatabase);

      expect(deployRunner.processVersion).not.toHaveBeenCalled();
      expect((await fixOf('f1'))?.reason).toBe(refusalOf('fix/shop-1', 'packages/db/package.json'));
    });

    it('should refuse a manifest that a release adds under fix.ownerPaths', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findChangedFiles.mockResolvedValue(['packages/db/package.json']);
      projectCopyService.readFileAt.mockImplementation(async (_target, commit) =>
        Promise.resolve(commit === COMMITS.v130 ? manifestOf('1.3.0') : undefined)
      );

      await step(withDatabase);

      expect((await fixOf('f1'))?.status).toBe('needs_owner');
    });
  });

  describe('a fix a refused release holds for the owner', () => {
    it('should check the gate again and deploy once it passes, taking needs-owner off the ticket', async () => {
      await journals([withFix('f1', { status: 'needs_owner' as never, reason: refusalOf('v1.2.0', 'src/migrations/0007-total.ts') })]);

      await step();

      expect(deployedRefs()).toEqual(['v1.3.0']);
      expect((await fixOf('f1'))?.status).toBe('deployed');
      expect(deployTicketsService.clearOwnerHold).toHaveBeenCalledWith(target, [expect.objectContaining({ ticketId: 'SHOP-f1' })]);
      expect(deployTicketsService.askOwner).not.toHaveBeenCalled();
    });

    it('should not tell the owner the same refusal again, and tell a new one', async () => {
      await journals([withFix('f1', {})]);
      projectCopyService.findChangedFiles.mockResolvedValue(['src/migrations/0007-total.ts']);

      await step();
      await step();

      expect(deployTicketsService.askOwner).toHaveBeenCalledTimes(1);

      projectCopyService.findChangedFiles.mockResolvedValue(['src/migrations/0008-tax.ts']);
      await step();

      expect(deployTicketsService.askOwner).toHaveBeenCalledTimes(2);
      expect((await fixOf('f1'))?.reason).toBe(refusalOf('v1.2.0', 'src/migrations/0008-tax.ts'));
      expect(deployTicketsService.clearOwnerHold).not.toHaveBeenCalled();
    });

    it('should verify a held fix when production already runs its release, taking needs-owner off', async () => {
      await journals([withFix('f1', { status: 'needs_owner' as never, reason: 'refused' })]);
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.v130 });

      await step();

      expect((await fixOf('f1'))?.status).toBe('verified');
      expect(deployTicketsService.clearOwnerHold).toHaveBeenCalledWith(target, [expect.objectContaining({ ticketId: 'SHOP-f1' })]);
    });
  });

  describe('a rollback', () => {
    it('should roll back a release that does not start, stop deployments and take the fix back', async () => {
      await journals([withFix('f1', {})]);
      deployRunner.processVersion.mockResolvedValueOnce({
        ok: false,
        problem: 'no health within DEPLOY_START_TIMEOUT_MS: /health answered 503'
      });

      await step();

      expect(deployedRefs()).toEqual(['v1.3.0', 'v1.2.0']);
      expect(await deploysStore.findOne('shop')).toMatchObject({
        status: 'rolled_back',
        stopped: true,
        reason: 'the release did not start: no health within DEPLOY_START_TIMEOUT_MS: /health answered 503'
      });
      expect((await fixOf('f1'))?.status).toBe('rolled_back');
      expect(deployTicketsService.reportRolledBack).toHaveBeenCalledWith(
        target,
        expect.objectContaining({ status: 'rolled_back' }),
        [expect.objectContaining({ ticketId: 'SHOP-f1' })],
        true
      );
      expect(deployTicketsService.reportStarted).not.toHaveBeenCalled();
    });

    it('should record a rollback that did not help either as failed and say so', async () => {
      await journals([withFix('f1', {})]);
      deployRunner.processVersion.mockResolvedValue({ ok: false, problem: './service start ended with code 1' });

      await step();

      expect(await deploysStore.findOne('shop')).toMatchObject({
        status: 'failed',
        stopped: true,
        reason: 'the release did not start: ./service start ended with code 1; the rollback: ./service start ended with code 1'
      });
      expect(deployTicketsService.reportRolledBack.mock.calls[0]?.[3]).toBe(false);
    });

    it('should leave alone a fix that started a new run since', async () => {
      await journals([withFix('f1', { status: 'planned' as never })], recordOf({ status: 'starting' as never }));
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.v130 });
      healthChecker.check.mockResolvedValue({ ok: false, problem: 'down' });
      deployRunner.processVersion.mockResolvedValue({ ok: true });

      await step();
      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('rolled_back');
      expect((await fixOf('f1'))?.status).toBe('planned');
      expect(deployTicketsService.reportRolledBack.mock.calls[0]?.[2]).toEqual([]);
    });

    it('should not deploy the next release until the owner resumes', async () => {
      await journals([withFix('f1', {})], recordOf({ status: 'rolled_back' as never, stopped: true }));

      await step();

      expect(projectCopyService.fetchTags).not.toHaveBeenCalled();
    });
  });

  describe('the start phase', () => {
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-04T10:10:00.000Z'));
      await journals([withFix('f1', { status: 'deployed' as never, deployedVersion: '1.3.0' })], recordOf());
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.v130 });
    });

    it('should go on while health passes and the phase lasts', async () => {
      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('starting');
      expect(deployTicketsService.reportLive).not.toHaveBeenCalled();
    });

    it('should verify the fixes and move the tickets to Done once DEPLOY_START_WATCH_MS passed since the first health', async () => {
      vi.setSystemTime(new Date(Date.parse('2026-01-04T10:05:00.000Z') + WATCH_MS - 1));
      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('starting');

      vi.setSystemTime(new Date(Date.parse('2026-01-04T10:05:00.000Z') + WATCH_MS));
      await step();

      expect(await deploysStore.findOne('shop')).toMatchObject({ status: 'live', endedAt: '2026-01-04T10:20:00.000Z' });
      expect(await fixOf('f1')).toMatchObject({ status: 'verified', verifiedAt: '2026-01-04T10:20:00.000Z' });
      expect(deployTicketsService.reportLive).toHaveBeenCalledTimes(1);
    });

    it('should roll back after HEALTH_FAILURES_TO_ALERT failed checks in a row, not after one', async () => {
      healthChecker.check.mockResolvedValue({ ok: false, problem: '/health answered 503' });

      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('starting');

      await step();

      expect(deployedRefs()).toEqual(['v1.2.0']);
      expect(await deploysStore.findOne('shop')).toMatchObject({
        status: 'rolled_back',
        reason: 'health failed 2 times in a row in the start phase: /health answered 503'
      });
    });

    it('should count failures in a row only', async () => {
      healthChecker.check
        .mockResolvedValueOnce({ ok: false, problem: 'down' })
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({ ok: false, problem: 'down' });

      await step();
      await step();
      await step();

      expect(deployRunner.processVersion).not.toHaveBeenCalled();
    });

    it('should go on under the pause file', async () => {
      limitsService.isPaused.mockResolvedValue(true);
      vi.setSystemTime(new Date('2026-01-04T11:00:00.000Z'));

      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('live');
    });

    it('should switch the rollback off when HEAD of the folder left the release', async () => {
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.other, branch: 'main' });

      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('superseded');
      expect((await fixOf('f1'))?.status).toBe('verified');
      expect(deployTicketsService.reportSuperseded).toHaveBeenCalledTimes(1);
      expect(healthChecker.check).not.toHaveBeenCalled();
    });

    it('should switch the rollback off when the log carries a newer version, and not for an older one', async () => {
      subjectUnderTest.noticeVersion('shop', '1.2.0');
      subjectUnderTest.noticeVersion('shop', 'dev');
      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('starting');

      subjectUnderTest.noticeVersion('shop', '1.4.0');
      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('superseded');
    });

    it('should not take a failing git for production leaving the release', async () => {
      projectCopyService.findHead.mockRejectedValue(new Error('git rev-parse ended with code 128'));

      await step();

      expect((await deploysStore.findOne('shop'))?.status).toBe('starting');
    });
  });

  describe('after a restart of the watcher', () => {
    it('should start the phase of an interrupted deployment whose release runs and answers', async () => {
      await journals([withFix('f1', {})], recordOf({ status: 'deploying' as never, healthyAt: undefined }));
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.v130 });

      await step();

      expect(deployRunner.processVersion).not.toHaveBeenCalled();
      expect((await deploysStore.findOne('shop'))?.status).toBe('starting');
      expect((await fixOf('f1'))?.status).toBe('deployed');
    });

    it('should roll back an interrupted deployment that does not answer or was not switched', async () => {
      await journals([withFix('f1', {})], recordOf({ status: 'deploying' as never, healthyAt: undefined }));
      healthChecker.check.mockResolvedValue({ ok: false, problem: '/health did not answer' });

      await step();

      expect(deployedRefs()).toEqual(['v1.2.0']);
      expect((await deploysStore.findOne('shop'))?.reason).toBe(
        'the deployment was interrupted and the release does not answer: /health did not answer'
      );
    });

    it('should end an interrupted rollback whose previous version runs and answers', async () => {
      await journals(
        [withFix('f1', { status: 'deployed' as never })],
        recordOf({ status: 'rolling_back' as never, reason: 'health failed' })
      );

      await step();

      expect(deployRunner.processVersion).not.toHaveBeenCalled();
      expect(await deploysStore.findOne('shop')).toMatchObject({ status: 'rolled_back', stopped: true, reason: 'health failed' });
    });

    it('should run an interrupted rollback again when the previous version is not in place', async () => {
      await journals(
        [withFix('f1', { status: 'deployed' as never })],
        recordOf({ status: 'rolling_back' as never, reason: 'health failed' })
      );
      projectCopyService.findHead.mockResolvedValue({ commit: COMMITS.v130 });

      await step();

      expect(deployedRefs()).toEqual(['v1.2.0']);
      expect((await deploysStore.findOne('shop'))?.status).toBe('rolled_back');
    });
  });

  describe('isRestarting', () => {
    it('should be true while a deployment or a rollback restarts the target, and false otherwise', async () => {
      expect(await subjectUnderTest.isRestarting('shop')).toBe(false);

      for (const [status, restarting] of [
        ['deploying', true],
        ['rolling_back', true],
        ['starting', false],
        ['live', false],
        ['rolled_back', false]
      ] as const) {
        await deploysStore.save(recordOf({ status: status as never }));

        expect(await subjectUnderTest.isRestarting('shop')).toBe(restarting);
      }
    });
  });

  it('should log a failed step and take the target again at the next pass', async () => {
    await journals([withFix('f1', {})]);
    projectCopyService.fetchTags.mockRejectedValueOnce(new Error('git fetch ended with code 128'));

    await step();
    await step();

    expect(projectCopyService.fetchTags).toHaveBeenCalledTimes(2);
    expect(deployedRefs()).toEqual(['v1.3.0']);
  });

  it('should run one step per target at a time', async () => {
    await journals([withFix('f1', {})]);

    subjectUnderTest.startNext([target]);
    subjectUnderTest.startNext([target]);
    await subjectUnderTest.onApplicationShutdown();

    expect(deployRunner.processVersion).toHaveBeenCalledTimes(1);
  });
});
