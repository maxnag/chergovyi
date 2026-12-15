import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEPLOY_SETTINGS, DEPLOY_TAGS } from '../../../../test/fixtures/deploy-target.fixture.js';
import { FIX_SETTINGS } from '../../../../test/fixtures/fix-context.fixture.js';
import { incidentFixture } from '../../../../test/fixtures/incident.fixture.js';
import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { PullRequestPublisher } from '../../fix/services/pull-request.publisher.js';
import { WorktreeService } from '../../fix/services/worktree.service.js';
import { GitHubClient } from '../../github/services/git-hub.client.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { LimitsService } from '../../limits/services/limits.service.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import { TargetsService } from '../../targets/services/targets.service.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import { PullRequestWatcher } from './pull-request.watcher.js';

/**
 * 10 minutes — the poll interval of the spec
 *
 * @type {number}
 */
const POLL_MS = 600_000;

/**
 * A target that publishes and one with fixes that does not
 */
const TARGETS = [
  targetFixture('/srv/shop', {
    youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
    fix: { ...FIX_SETTINGS, pullRequest: {} }
  }),
  targetFixture('/srv/blog', {
    name: 'blog',
    youTrack: { project: 'BLOG', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
    fix: FIX_SETTINGS
  }),
  targetFixture('/srv/cart', {
    name: 'cart',
    youTrack: { project: 'CART', tags: DEPLOY_TAGS },
    fix: { ...FIX_SETTINGS, pullRequest: {} },
    deploy: DEPLOY_SETTINGS
  })
];

/**
 * An incident of a target with a ticket and a fix in a status
 *
 * @param {string} fingerprint
 * @param {Partial<NonNullable<IIncident['fix']>>} fix
 * @param {string} targetName
 *
 * @returns {IIncident}
 */
function withFix(fingerprint: string, fix: Partial<NonNullable<IIncident['fix']>>, targetName = 'shop'): IIncident {
  return incidentFixture({
    fingerprint,
    targetName,
    ticketId: `SHOP-${fingerprint}`,
    fix: { status: 'committed' as never, attempts: 1, branch: `fix/shop-${fingerprint}`, startedAt: '2026-01-01T10:00:00.000Z', ...fix }
  });
}

/**
 * A fix in an open pull request
 *
 * @param {string} fingerprint
 * @param {number} pullNumber
 *
 * @returns {IIncident}
 */
function inPullRequest(fingerprint: string, pullNumber: number): IIncident {
  return withFix(fingerprint, {
    status: 'pull_request' as never,
    pullRequest: { number: pullNumber, url: `https://github.com/acme/shop/pull/${pullNumber}` }
  });
}

describe('PullRequestWatcher (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: PullRequestWatcher;
  let stateDir: string;
  let incidentsStore: IncidentsStore;
  let pullRequestPublisher: DeepMocked<PullRequestPublisher>;
  let worktreeService: DeepMocked<WorktreeService>;
  let limitsService: DeepMocked<LimitsService>;
  let gitHubClient: DeepMocked<GitHubClient>;
  let youTrackClient: DeepMocked<YouTrackClient>;
  let telegramNotifier: DeepMocked<TelegramNotifier>;

  /**
   * Put incidents into the journal file before the store loads it
   *
   * @param {readonly IIncident[]} incidents
   *
   * @returns {Promise<void>}
   */
  async function journal(incidents: readonly IIncident[]): Promise<void> {
    await writeFile(join(stateDir, 'incidents.json'), JSON.stringify({ incidents }));
  }

  /**
   * Start a poll and wait for it, as a shutdown would
   *
   * @returns {Promise<void>}
   */
  async function pollAndWait(): Promise<void> {
    subjectUnderTest.startNext();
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

  beforeEach(async () => {
    stateDir = await temporaryFolder('pull-request-state');
    await journal([]);
    pullRequestPublisher = createMock<PullRequestPublisher>();
    worktreeService = createMock<WorktreeService>();
    worktreeService.findOrigin.mockResolvedValue('git@github.com:acme/shop.git');
    limitsService = createMock<LimitsService>();
    limitsService.isPaused.mockResolvedValue(false);
    gitHubClient = createMock<GitHubClient>();
    gitHubClient.findPullRequest.mockImplementation(async (_repository, pullNumber) =>
      Promise.resolve({ number: pullNumber, url: `https://github.com/acme/shop/pull/${pullNumber}`, isOpen: true })
    );
    youTrackClient = createMock<YouTrackClient>();
    youTrackClient.linkOf.mockImplementation(id => `https://tracker.example/issue/${id}`);
    telegramNotifier = createMock<TelegramNotifier>();

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ CHERGOVYI_STATE_DIR: stateDir, PULL_REQUEST_POLL_MS: POLL_MS }));
    moduleFixture = await Test.createTestingModule({
      providers: [
        PullRequestWatcher,
        IncidentsStore,
        { provide: PullRequestPublisher, useValue: pullRequestPublisher },
        { provide: WorktreeService, useValue: worktreeService },
        { provide: LimitsService, useValue: limitsService },
        { provide: TargetsService, useValue: createMock<TargetsService>({ findAll: async () => Promise.resolve(TARGETS) }) },
        { provide: GitHubClient, useValue: gitHubClient },
        { provide: YouTrackClient, useValue: youTrackClient },
        { provide: TelegramNotifier, useValue: telegramNotifier },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(PullRequestWatcher);
    incidentsStore = moduleFixture.get(IncidentsStore);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('when it polls', () => {
    it('should poll at the first pass, then not again before PULL_REQUEST_POLL_MS has passed, then again', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
      await pollAndWait();
      vi.setSystemTime(new Date('2026-01-01T12:09:59.999Z'));
      await pollAndWait();

      expect(limitsService.isPaused).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date('2026-01-01T12:10:00.000Z'));
      await pollAndWait();

      expect(limitsService.isPaused).toHaveBeenCalledTimes(2);
    });

    it('should do nothing under the pause file', async () => {
      await journal([withFix('f1', {}), inPullRequest('f2', 7)]);
      limitsService.isPaused.mockResolvedValue(true);

      await pollAndWait();

      expect(pullRequestPublisher.publish).not.toHaveBeenCalled();
      expect(gitHubClient.findPullRequest).not.toHaveBeenCalled();
    });
  });

  describe('a committed fix', () => {
    it('should be published for a target that publishes, and left alone for one that does not', async () => {
      await journal([withFix('f1', {}), withFix('f2', {}, 'blog')]);

      await pollAndWait();

      expect(pullRequestPublisher.publish).toHaveBeenCalledTimes(1);
      expect(pullRequestPublisher.publish).toHaveBeenCalledWith(TARGETS[0], 'f1');
    });

    it('should leave alone a fix that waits for the owner, is merged or closed', async () => {
      await journal([
        withFix('f1', { status: 'needs_owner' as never }),
        withFix('f2', { status: 'merged' as never }),
        withFix('f3', { status: 'closed' as never })
      ]);

      await pollAndWait();

      expect(pullRequestPublisher.publish).not.toHaveBeenCalled();
      expect(gitHubClient.findPullRequest).not.toHaveBeenCalled();
    });
  });

  describe('a fix in a pull request', () => {
    it('should change nothing while the pull request is open', async () => {
      await journal([inPullRequest('f1', 7)]);

      await pollAndWait();

      expect(gitHubClient.findPullRequest).toHaveBeenCalledWith({ owner: 'acme', repo: 'shop' }, 7);
      expect((await fixOf('f1'))?.status).toBe('pull_request');
      expect(youTrackClient.createComment).not.toHaveBeenCalled();
      expect(telegramNotifier.send).not.toHaveBeenCalled();
    });

    it('should record a merge, move the ticket to Done and tell the owner', async () => {
      await journal([inPullRequest('f1', 7)]);
      gitHubClient.findPullRequest.mockResolvedValue({
        number: 7,
        url: 'https://github.com/acme/shop/pull/7',
        isOpen: false,
        mergedAt: '2026-01-02T10:00:00Z'
      });

      await pollAndWait();

      expect(await fixOf('f1')).toMatchObject({ status: 'merged', mergedAt: '2026-01-02T10:00:00Z', pullRequest: { number: 7 } });
      expect(youTrackClient.createComment).toHaveBeenCalledWith('SHOP-f1', 'Pull request #7 is merged (2026-01-02T10:00:00Z).');
      expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-f1', 'Stage', 'Done');
      expect(telegramNotifier.send).toHaveBeenCalledWith(
        'shop',
        'Fix of SHOP-f1 is merged: pull request #7\nhttps://tracker.example/issue/SHOP-f1'
      );
    });

    it('should record a merge of a target that deploys and leave the ticket for its release, not Done', async () => {
      await journal([withFix('f1', { status: 'pull_request' as never, pullRequest: { number: 7, url: 'u' } }, 'cart')]);
      gitHubClient.findPullRequest.mockResolvedValue({
        number: 7,
        url: 'https://github.com/acme/cart/pull/7',
        isOpen: false,
        mergedAt: '2026-01-02T10:00:00Z'
      });

      await pollAndWait();

      expect(await fixOf('f1')).toMatchObject({ status: 'merged', mergedAt: '2026-01-02T10:00:00Z' });
      expect(youTrackClient.createComment).toHaveBeenCalledWith(
        'SHOP-f1',
        'Pull request #7 is merged (2026-01-02T10:00:00Z). The fix waits for a release to be deployed.'
      );
      expect(youTrackClient.updateStage).not.toHaveBeenCalled();
      expect(telegramNotifier.send).toHaveBeenCalledWith(
        'cart',
        'Fix of SHOP-f1 is merged: pull request #7; it waits for a release\nhttps://tracker.example/issue/SHOP-f1'
      );
    });

    it('should record a pull request closed without a merge, leaving the stage of the ticket alone', async () => {
      await journal([inPullRequest('f1', 7)]);
      gitHubClient.findPullRequest.mockResolvedValue({ number: 7, url: 'https://github.com/acme/shop/pull/7', isOpen: false });

      await pollAndWait();

      expect((await fixOf('f1'))?.status).toBe('closed');
      expect(youTrackClient.createComment).toHaveBeenCalledWith(
        'SHOP-f1',
        'Pull request #7 is closed by the owner without a merge: the fix ended.'
      );
      expect(youTrackClient.updateStage).not.toHaveBeenCalled();
      expect(telegramNotifier.send).toHaveBeenCalledWith(
        'shop',
        'Pull request #7 of SHOP-f1 is closed without a merge: the fix ended, the owner decides\nhttps://tracker.example/issue/SHOP-f1'
      );
    });

    it('should record the merge even when the tracker fails', async () => {
      await journal([inPullRequest('f1', 7)]);
      gitHubClient.findPullRequest.mockResolvedValue({
        number: 7,
        url: 'https://github.com/acme/shop/pull/7',
        isOpen: false,
        mergedAt: '2026-01-02T10:00:00Z'
      });
      youTrackClient.createComment.mockRejectedValue(new Error('YouTrack answered 503'));

      await pollAndWait();

      expect((await fixOf('f1'))?.status).toBe('merged');
      expect(telegramNotifier.send).toHaveBeenCalledTimes(1);
    });

    it('should go on with the next fix when GitHub fails for one', async () => {
      await journal([inPullRequest('f1', 7), inPullRequest('f2', 8)]);
      gitHubClient.findPullRequest
        .mockRejectedValueOnce(new Error('GitHub answered 503 to GET /repos/acme/shop/pulls/7'))
        .mockResolvedValueOnce({ number: 8, url: 'https://github.com/acme/shop/pull/8', isOpen: false, mergedAt: '2026-01-02T10:00:00Z' });

      await pollAndWait();

      expect((await fixOf('f1'))?.status).toBe('pull_request');
      expect((await fixOf('f2'))?.status).toBe('merged');
    });
  });
});
