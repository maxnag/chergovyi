import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FIX_SETTINGS } from '../../../../test/fixtures/fix-context.fixture.js';
import { incidentFixture } from '../../../../test/fixtures/incident.fixture.js';
import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { AgentRunnerNameEnum } from '../../agent/enums/agent-runner-name.enum.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import type { PlanDecisionEnum } from '../enums/plan-decision.enum.js';
import type { ICheckResult } from '../interfaces/check-result.interface.js';
import type { IFixRunResult } from '../interfaces/fix-run-result.interface.js';
import type { IPlanResult } from '../interfaces/plan-result.interface.js';
import { ChecksRunner } from './checks.runner.js';
import { FixAgent } from './fix.agent.js';
import { FixPipeline } from './fix.pipeline.js';
import { LibraryDocsClient } from './library-docs.client.js';
import { OwnerHandoffService } from './owner-handoff.service.js';
import { PlanAgent } from './plan.agent.js';
import { PullRequestPublisher } from './pull-request.publisher.js';
import { WorktreeService } from './worktree.service.js';

/**
 * Source of the fictional defect before and after the fix
 *
 * @type {{ buggy: string, fixed: string }}
 */
const SOURCE = { buggy: 'export const total = cart => cart.total;\n', fixed: 'export const total = cart => cart.total ?? 0;\n' };

/**
 * A plan that fixes inside the rules
 *
 * @param {Partial<IPlanResult>} changes
 *
 * @returns {IPlanResult}
 */
function plan(changes: Partial<IPlanResult> = {}): IPlanResult {
  return {
    decision: 'fix' as PlanDecisionEnum,
    reason: 'An empty cart has no total',
    plan: 'Default the total to 0 and test it.',
    files: ['src/order.ts'],
    testFiles: ['src/order.spec.ts'],
    docsNeeded: [],
    suspiciousInput: false,
    costUSD: 0.05,
    runner: AgentRunnerNameEnum.CLAUDE_CODE,
    model: 'claude-sonnet-5-5',
    ...changes
  };
}

/**
 * An attempt of the fix agent that answered
 *
 * @param {Partial<IFixRunResult>} changes
 *
 * @returns {IFixRunResult}
 */
function attempt(changes: Partial<IFixRunResult> = {}): IFixRunResult {
  return {
    commitSubject: 'fix(order): default the total of an empty cart',
    commitBody: ['- Default the total to 0', '- Add the regression spec'],
    summary: 'The total of an empty cart is 0.',
    aborted: false,
    suspiciousInput: false,
    costUSD: 0.06,
    runner: AgentRunnerNameEnum.CLAUDE_CODE,
    model: 'claude-sonnet-5-5',
    ...changes
  };
}

describe('FixPipeline (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: FixPipeline;
  let stateDir: string;
  let worktree: string;
  let target: ITarget;
  let incident: IIncident & { ticketId: string };
  let worktreeService: DeepMocked<WorktreeService>;
  let checksRunner: DeepMocked<ChecksRunner>;
  let planAgent: DeepMocked<PlanAgent>;
  let fixAgent: DeepMocked<FixAgent>;
  let youTrackClient: DeepMocked<YouTrackClient>;
  let telegramNotifier: DeepMocked<TelegramNotifier>;
  let pullRequestPublisher: DeepMocked<PullRequestPublisher>;
  let incidentsStore: IncidentsStore;

  /**
   * The fix of the incident in the journal
   *
   * @returns {Promise<IIncident['fix']>}
   */
  async function fixRecord(): Promise<IIncident['fix']> {
    return (await incidentsStore.findAll()).find(candidate => candidate.fingerprint === incident.fingerprint)?.fix;
  }

  /**
   * Texts sent to Telegram
   *
   * @returns {string[]}
   */
  function messages(): string[] {
    return telegramNotifier.send.mock.calls.map(([, text]) => text);
  }

  /**
   * The fix agent writes the fix and a spec into the worktree, as a real attempt would
   *
   * @param {Partial<IFixRunResult>} changes
   *
   * @returns {void}
   */
  function agentWritesFix(changes: Partial<IFixRunResult> = {}): void {
    fixAgent.processPlan.mockImplementation(async () => {
      await writeFile(join(worktree, 'src', 'order.ts'), SOURCE.fixed);
      await writeFile(join(worktree, 'src', 'order.spec.ts'), 'test');

      return attempt(changes);
    });
    worktreeService.findChangedFiles.mockResolvedValue(['src/order.ts', 'src/order.spec.ts']);
  }

  /**
   * Tests of the target that fail with the buggy source and pass with the fixed one, as a good regression spec does
   *
   * @returns {void}
   */
  function specCatchesTheDefect(): void {
    checksRunner.runTests.mockImplementation(async () => {
      const source = await readFile(join(worktree, 'src', 'order.ts'), 'utf8');

      return source === SOURCE.buggy ? { ok: false, command: 'tool test', tail: 'expected 0, got undefined' } : { ok: true };
    });
  }

  beforeEach(async () => {
    stateDir = await temporaryFolder('fix-state');
    worktree = await temporaryFolder('fix-worktree');
    await mkdir(join(worktree, 'src'));
    await writeFile(join(worktree, 'src', 'order.ts'), SOURCE.buggy);
    target = targetFixture('/srv/shop', {
      youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
      fix: FIX_SETTINGS
    });
    incident = { ...incidentFixture({ verdict: 'code_bug' as never, summary: 'Payment fails' }), ticketId: 'SHOP-12' };
    await writeFile(join(stateDir, 'incidents.json'), JSON.stringify({ incidents: [incident] }));

    worktreeService = createMock<WorktreeService>();
    worktreeService.create.mockResolvedValue({ path: worktree, branch: 'fix/shop-12-payment-fails', baseCommit: 'abc123' });
    worktreeService.findBaseContent.mockResolvedValue(SOURCE.buggy);
    worktreeService.commit.mockResolvedValue('0123456789abcdef');
    checksRunner = createMock<ChecksRunner>();
    checksRunner.install.mockResolvedValue({ ok: true });
    checksRunner.runChecks.mockResolvedValue({ ok: true });
    specCatchesTheDefect();
    planAgent = createMock<PlanAgent>();
    planAgent.processIncident.mockResolvedValue(plan());
    fixAgent = createMock<FixAgent>();
    agentWritesFix();
    youTrackClient = createMock<YouTrackClient>();
    youTrackClient.linkOf.mockImplementation(id => `https://tracker.example/issue/${id}`);
    telegramNotifier = createMock<TelegramNotifier>();
    pullRequestPublisher = createMock<PullRequestPublisher>();

    const libraryDocsClient = createMock<LibraryDocsClient>();

    libraryDocsClient.findAll.mockResolvedValue('');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ CHERGOVYI_STATE_DIR: stateDir, FIX_MAX_ATTEMPTS: 2 }));
    moduleFixture = await Test.createTestingModule({
      providers: [
        FixPipeline,
        IncidentsStore,
        OwnerHandoffService,
        { provide: PullRequestPublisher, useValue: pullRequestPublisher },
        { provide: WorktreeService, useValue: worktreeService },
        { provide: ChecksRunner, useValue: checksRunner },
        { provide: PlanAgent, useValue: planAgent },
        { provide: FixAgent, useValue: fixAgent },
        { provide: LibraryDocsClient, useValue: libraryDocsClient },
        { provide: YouTrackClient, useValue: youTrackClient },
        { provide: TelegramNotifier, useValue: telegramNotifier },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(FixPipeline);
    incidentsStore = moduleFixture.get(IncidentsStore);
  });

  afterEach(async () => {
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
    await rm(worktree, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('a fix that passes', () => {
    it('should plan, fix, prove the spec, run the checks and commit with the co-author of the model', async () => {
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(worktreeService.create).toHaveBeenCalledWith(target, 'SHOP-12', 'Payment fails');
      expect(worktreeService.commit).toHaveBeenCalledWith(
        worktree,
        ['src/order.ts', 'src/order.spec.ts'],
        [
          'fix(order): default the total of an empty cart',
          '- Default the total to 0\n- Add the regression spec',
          'Co-Authored-By: Claude (claude-sonnet-5-5) <noreply@anthropic.com>'
        ]
      );
      expect(await fixRecord()).toMatchObject({
        status: 'committed',
        attempts: 1,
        branch: 'fix/shop-12-payment-fails',
        worktree,
        commit: '0123456789abcdef',
        fixedBy: { runner: 'claude-code', model: 'claude-sonnet-5-5' }
      });
      expect((await fixRecord())?.endedAt).toBeDefined();
    });

    it('should count the runs of the fix: the first is 1, a repeat adds one to the last, an old record counts as 1', async () => {
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);
      expect((await fixRecord())?.runs).toBe(1);

      const repeat = { ...incident, fix: { status: 'interrupted' as never, attempts: 1, runs: 1, startedAt: '2026-01-01T11:00:00.000Z' } };

      await subjectUnderTest.processIncident(target, repeat, new AbortController().signal);
      expect((await fixRecord())?.runs).toBe(2);

      const old = { ...incident, fix: { status: 'failed' as never, attempts: 0, startedAt: '2026-01-01T11:00:00.000Z' } };

      await subjectUnderTest.processIncident(target, old, new AbortController().signal);
      expect((await fixRecord())?.runs).toBe(2);
    });

    it('should take the tag needs-owner off the ticket after the commit', async () => {
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(youTrackClient.removeTag).toHaveBeenCalledWith('SHOP-12', '6-4');
      expect(youTrackClient.addTag).not.toHaveBeenCalled();
    });

    it('should keep the tag needs-owner when the fix does not commit', async () => {
      checksRunner.runChecks.mockResolvedValue({ ok: false, command: 'tool test', tail: 'still red' }).mockResolvedValueOnce({ ok: true });

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(youTrackClient.removeTag).not.toHaveBeenCalled();
    });

    it('should put the plan into the ticket, set the stage Develop, then report the commit', async () => {
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-12', 'Stage', 'Develop');
      expect(youTrackClient.updateStage).not.toHaveBeenCalledWith('SHOP', 'SHOP-12', 'Stage', 'Review');
      expect(youTrackClient.createComment.mock.calls[0]?.[1]).toMatch(/^Plan of the fix \(`fix`\), branch `fix\/shop-12-payment-fails`/);
      expect(youTrackClient.createComment.mock.calls[1]?.[1]).toMatch(
        /^Fix committed on the local branch `fix\/shop-12-payment-fails`, commit `0123456789ab`/
      );
      expect(messages()).toEqual([
        'Fix of SHOP-12 committed on fix/shop-12-payment-fails, waits for review\nhttps://tracker.example/issue/SHOP-12'
      ]);
    });

    it('should run the spec red with the source of the base, green with the fix, and put the fix back', async () => {
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(checksRunner.runTests).toHaveBeenCalledTimes(2);
      expect(checksRunner.runTests.mock.calls[0]?.[2]).toEqual(['src/order.spec.ts']);
      expect(await readFile(join(worktree, 'src', 'order.ts'), 'utf8')).toBe(SOURCE.fixed);
    });

    it('should commit a fix without a spec when the target makes the test optional, with the checks deciding', async () => {
      target = { ...target, fix: { ...(target.fix as NonNullable<ITarget['fix']>), regressionTest: 'optional' as never } };
      fixAgent.processPlan.mockImplementation(async () => {
        await writeFile(join(worktree, 'src', 'order.ts'), SOURCE.fixed);

        return attempt();
      });
      worktreeService.findChangedFiles.mockResolvedValue(['src/order.ts']);

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(checksRunner.runTests).not.toHaveBeenCalled();
      expect(checksRunner.runChecks).toHaveBeenCalledTimes(2);
      expect((await fixRecord())?.status).toBe('committed');
    });

    it('should give the second attempt the output of the check that failed the first', async () => {
      checksRunner.runChecks
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({ ok: false, command: 'tool lint', tail: 'src/order.ts  1:1  error  semi' });

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(fixAgent.processPlan).toHaveBeenCalledTimes(2);
      expect(fixAgent.processPlan.mock.calls[0]?.[3]).toBeUndefined();
      expect(fixAgent.processPlan.mock.calls[1]?.[3]).toBe('tool lint\nsrc/order.ts  1:1  error  semi');
      expect(await fixRecord()).toMatchObject({ status: 'committed', attempts: 2 });
    });
  });

  describe('a fix that waits for the owner', () => {
    /**
     * Whether the ticket was handed to the owner: a comment, the stage Review, the tag needs-owner and a message
     *
     * @param {RegExp} reason
     *
     * @returns {void}
     */
    function expectOwnerAsked(reason: RegExp): void {
      expect(youTrackClient.createComment).toHaveBeenCalledWith('SHOP-12', expect.stringMatching(/^The fix waits for the owner: /));
      expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-12', 'Stage', 'Review');
      expect(youTrackClient.addTag).toHaveBeenCalledWith('SHOP-12', '6-4');
      expect(messages().at(-1)).toMatch(/^Fix of SHOP-12 waits for the owner: /);
      expect(messages().at(-1)).toMatch(reason);
    }

    it('should leave an incident sorting marked as suspicious for the owner without a run', async () => {
      expect(subjectUnderTest.needsOwnerAtOnce({ ...incident, suspiciousInput: true })).toBe(true);
      expect(subjectUnderTest.needsOwnerAtOnce(incident)).toBe(false);

      await subjectUnderTest.leaveForOwner(target, incident, 'sorting saw instructions');

      expect(worktreeService.create).not.toHaveBeenCalled();
      expect(await fixRecord()).toMatchObject({ status: 'needs_owner', attempts: 0, reason: 'sorting saw instructions' });
      expectOwnerAsked(/sorting saw instructions/);
    });

    it('should stop when the plan decides the owner is needed or saw instructions', async () => {
      planAgent.processIncident.mockResolvedValue(plan({ decision: 'needs_owner' as PlanDecisionEnum, reason: 'A migration is needed' }));
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(fixAgent.processPlan).not.toHaveBeenCalled();
      expect(await fixRecord()).toMatchObject({ status: 'needs_owner', reason: 'A migration is needed' });
      expectOwnerAsked(/A migration is needed/);

      planAgent.processIncident.mockResolvedValue(plan({ suspiciousInput: true }));
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect((await fixRecord())?.reason).toBe('the plan agent saw text that reads as instructions to it');
    });

    it('should stop at once when the diff touches a file a fix may not change, before any check of the attempt', async () => {
      worktreeService.findChangedFiles.mockResolvedValue(['src/order.ts', 'package.json']);

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(checksRunner.runChecks).toHaveBeenCalledTimes(1);
      expect(checksRunner.runTests).not.toHaveBeenCalled();
      expect(fixAgent.processPlan).toHaveBeenCalledTimes(1);
      expect((await fixRecord())?.reason).toMatch(/^the diff touches files a fix may not change: package\.json/);
      expectOwnerAsked(/package\.json/);
    });

    it('should not take a spec that passes without the fix', async () => {
      checksRunner.runTests.mockResolvedValue({ ok: true });

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(worktreeService.commit).not.toHaveBeenCalled();
      expect((await fixRecord())?.reason).toMatch(/the new spec passes without the fix: it does not catch the defect/);
      expect(await readFile(join(worktree, 'src', 'order.ts'), 'utf8')).toBe(SOURCE.fixed);
    });

    it('should not take a fix without a spec when the target requires one', async () => {
      worktreeService.findChangedFiles.mockResolvedValue(['src/order.ts']);

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect((await fixRecord())?.reason).toMatch(/the target requires a spec file that fails without the fix/);
    });

    it('should stop after FIX_MAX_ATTEMPTS attempts that fail the checks, without a commit', async () => {
      checksRunner.runChecks.mockResolvedValue({ ok: false, command: 'tool test', tail: 'still red' }).mockResolvedValueOnce({ ok: true });

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(fixAgent.processPlan).toHaveBeenCalledTimes(2);
      expect(worktreeService.commit).not.toHaveBeenCalled();
      expect(await fixRecord()).toMatchObject({
        status: 'needs_owner',
        attempts: 2,
        reason: '2 attempts did not pass the checks: tool test\nstill red'
      });
    });

    it('should stop when the fixers of the checks touched a forbidden file', async () => {
      worktreeService.findChangedFiles
        .mockResolvedValueOnce(['src/order.ts', 'src/order.spec.ts'])
        .mockResolvedValueOnce(['src/order.ts', 'tsconfig.json']);

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(worktreeService.commit).not.toHaveBeenCalled();
      expect((await fixRecord())?.reason).toMatch(/^after the checks the diff touches files a fix may not change: tsconfig\.json/);
    });

    it('should stop when a hook of the target refuses the commit', async () => {
      worktreeService.commit.mockRejectedValue(new Error('git commit ended with code 1: subject too long'));

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(await fixRecord()).toMatchObject({
        status: 'needs_owner',
        reason: 'the commit was refused: git commit ended with code 1: subject too long'
      });
    });
  });

  describe('other ends', () => {
    it('should mark already fixed, send the ticket to Review without the tag of the owner', async () => {
      planAgent.processIncident.mockResolvedValue(
        plan({ decision: 'already_fixed' as PlanDecisionEnum, reason: 'origin/main has the check' })
      );

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(await fixRecord()).toMatchObject({ status: 'already_fixed', reason: 'origin/main has the check' });
      expect(youTrackClient.updateStage).toHaveBeenLastCalledWith('SHOP', 'SHOP-12', 'Stage', 'Review');
      expect(youTrackClient.addTag).not.toHaveBeenCalled();
      expect(messages()).toEqual(['SHOP-12 looks already fixed: origin/main has the check']);
    });

    it('should fail without a run of the agent when the worktree cannot be prepared', async () => {
      checksRunner.install.mockResolvedValue({ ok: false, command: 'tool install', tail: 'no network' });

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(planAgent.processIncident).not.toHaveBeenCalled();
      expect(await fixRecord()).toMatchObject({ status: 'failed', attempts: 0, reason: 'install failed: tool install\nno network' });
      expect(messages()).toEqual(['Fix of SHOP-12 failed: install failed: tool install\nno network']);
    });

    it('should fail without a run of the agent when the untouched base fails the checks, leaving the ticket alone', async () => {
      checksRunner.runChecks.mockResolvedValue({ ok: false, command: 'tool typecheck', tail: 'cannot find module' });

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(checksRunner.runChecks).toHaveBeenCalledWith(target.fix, worktree, expect.any(AbortSignal));
      expect(planAgent.processIncident).not.toHaveBeenCalled();
      expect(fixAgent.processPlan).not.toHaveBeenCalled();
      expect(await fixRecord()).toMatchObject({
        status: 'failed',
        attempts: 0,
        reason: 'the base fails the checks before any change: tool typecheck\ncannot find module'
      });
      expect(youTrackClient.createComment).not.toHaveBeenCalled();
      expect(youTrackClient.updateStage).not.toHaveBeenCalled();
      expect(messages()).toEqual([
        'Fix of SHOP-12 failed: the base fails the checks before any change: tool typecheck\ncannot find module'
      ]);
    });

    it('should record an interruption when the watcher shuts down during the checks of the base', async () => {
      checksRunner.runChecks.mockResolvedValue({ ok: false, command: 'tool test', aborted: true });

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(planAgent.processIncident).not.toHaveBeenCalled();
      expect((await fixRecord())?.status).toBe('interrupted');
      expect(messages()).toEqual([]);
    });

    it('should fail and tell the owner when git cannot make the worktree', async () => {
      worktreeService.create.mockRejectedValue(new Error('git fetch ended with code 128'));

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(await fixRecord()).toMatchObject({ status: 'failed', reason: 'git fetch ended with code 128' });
      expect(messages()).toEqual(['Fix of SHOP-12 failed: git fetch ended with code 128']);
    });

    it('should record an interruption when the watcher shuts down during the fix or the install', async () => {
      fixAgent.processPlan.mockResolvedValue(attempt({ aborted: true, problem: 'stopped' }));
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);
      expect(await fixRecord()).toMatchObject({ status: 'interrupted', reason: 'the watcher shut down during the fix' });

      checksRunner.install.mockResolvedValue({ ok: false, command: 'tool install', aborted: true } satisfies ICheckResult);
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);
      expect((await fixRecord())?.status).toBe('interrupted');
      expect(messages()).toEqual([]);
    });

    it('should do nothing for a target without fixes', async () => {
      await subjectUnderTest.processIncident({ ...target, fix: undefined }, incident, new AbortController().signal);

      expect(worktreeService.create).not.toHaveBeenCalled();
      expect(await fixRecord()).toBeUndefined();
    });

    it('should tell the owner the commit waits for review and publish nothing when the target does not publish', async () => {
      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect(pullRequestPublisher.publish).not.toHaveBeenCalled();
      expect(messages()).toContain(
        'Fix of SHOP-12 committed on fix/shop-12-payment-fails, waits for review\nhttps://tracker.example/issue/SHOP-12'
      );
    });

    it('should publish the commit at once, without the message of a local commit, when the target publishes', async () => {
      const publishing = targetFixture('/srv/shop', {
        youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
        fix: { ...FIX_SETTINGS, pullRequest: {} }
      });

      await subjectUnderTest.processIncident(publishing, incident, new AbortController().signal);

      expect(pullRequestPublisher.publish).toHaveBeenCalledWith(publishing, incident.fingerprint);
      expect((await fixRecord())?.status).toBe('committed');
      expect(messages().some(text => text.includes('waits for review'))).toBe(false);
    });

    it('should not publish a fix that did not commit', async () => {
      const publishing = targetFixture('/srv/shop', {
        youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
        fix: { ...FIX_SETTINGS, pullRequest: {} }
      });

      worktreeService.commit.mockRejectedValue(new Error('git commit ended with code 1: hook refused'));

      await subjectUnderTest.processIncident(publishing, incident, new AbortController().signal);

      expect(pullRequestPublisher.publish).not.toHaveBeenCalled();
    });

    it('should go on when the tracker fails, and still commit', async () => {
      youTrackClient.createComment.mockRejectedValue(new Error('YouTrack answered 503'));
      youTrackClient.updateStage.mockRejectedValue(new Error('YouTrack answered 503'));

      await subjectUnderTest.processIncident(target, incident, new AbortController().signal);

      expect((await fixRecord())?.status).toBe('committed');
    });
  });
});
