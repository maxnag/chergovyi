import { rm, writeFile } from 'node:fs/promises';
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
import { GitHubClient } from '../../github/services/git-hub.client.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import { OwnerHandoffService } from './owner-handoff.service.js';
import { PullRequestPublisher } from './pull-request.publisher.js';
import { WorktreeService } from './worktree.service.js';

/**
 * Branch of the fix of the fictional incident
 *
 * @type {string}
 */
const BRANCH = 'fix/shop-12-payment-fails';

/**
 * A diff of the fix without a finding
 *
 * @type {string}
 */
const CLEAN_DIFF = [
  'diff --git a/src/order.ts b/src/order.ts',
  '--- a/src/order.ts',
  '+++ b/src/order.ts',
  '@@ -3 +3 @@',
  '+  return total ?? 0;'
].join('\n');

/**
 * A target with fixes, publishing or not
 *
 * @param {Readonly<Record<string, unknown>> | undefined} pullRequest
 *
 * @returns {ITarget}
 */
function targetOf(pullRequest: Readonly<Record<string, unknown>> | undefined): ITarget {
  return targetFixture('/srv/shop', {
    youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
    fix: { ...FIX_SETTINGS, ...(pullRequest ? { pullRequest } : {}) }
  });
}

describe('PullRequestPublisher (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: PullRequestPublisher;
  let stateDir: string;
  let incidentsStore: IncidentsStore;
  let worktreeService: DeepMocked<WorktreeService>;
  let ownerHandoffService: DeepMocked<OwnerHandoffService>;
  let gitHubClient: DeepMocked<GitHubClient>;
  let youTrackClient: DeepMocked<YouTrackClient>;
  let telegramNotifier: DeepMocked<TelegramNotifier>;
  const target = targetOf({});
  const incident: IIncident = incidentFixture({
    verdict: 'code_bug' as never,
    ticketId: 'SHOP-12',
    fix: {
      status: 'committed' as never,
      attempts: 1,
      branch: BRANCH,
      commit: '0123456789abcdef',
      reason: 'The total of an empty cart is 0.',
      fixedBy: { runner: 'claude-code', model: 'claude-sonnet-5-5' },
      startedAt: '2026-01-01T10:00:00.000Z',
      endedAt: '2026-01-01T10:20:00.000Z'
    }
  });

  /**
   * The fix of the incident in the journal
   *
   * @returns {Promise<IIncident['fix']>}
   */
  async function fixRecord(): Promise<IIncident['fix']> {
    return (await incidentsStore.findOne(incident.fingerprint))?.fix;
  }

  /**
   * Put an incident into the journal file before the store loads it
   *
   * @param {IIncident} recorded
   *
   * @returns {Promise<void>}
   */
  async function journal(recorded: IIncident): Promise<void> {
    await writeFile(join(stateDir, 'incidents.json'), JSON.stringify({ incidents: [recorded] }));
  }

  beforeEach(async () => {
    stateDir = await temporaryFolder('publisher-state');
    await journal(incident);
    worktreeService = createMock<WorktreeService>();
    worktreeService.hasBranch.mockResolvedValue(true);
    worktreeService.diffAgainstBase.mockResolvedValue({ diff: CLEAN_DIFF, files: ['src/order.ts'] });
    worktreeService.push.mockResolvedValue();
    worktreeService.findOrigin.mockResolvedValue('git@github.com:acme/shop.git');
    worktreeService.findSubject.mockResolvedValue('fix(order): default the total of an empty cart');
    ownerHandoffService = createMock<OwnerHandoffService>();
    gitHubClient = createMock<GitHubClient>();
    gitHubClient.createPullRequest.mockResolvedValue({ number: 7, url: 'https://github.com/acme/shop/pull/7', isOpen: true });
    youTrackClient = createMock<YouTrackClient>();
    youTrackClient.linkOf.mockImplementation(id => `https://tracker.example/issue/${id}`);
    telegramNotifier = createMock<TelegramNotifier>();

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ CHERGOVYI_STATE_DIR: stateDir }));
    moduleFixture = await Test.createTestingModule({
      providers: [
        PullRequestPublisher,
        IncidentsStore,
        { provide: WorktreeService, useValue: worktreeService },
        { provide: OwnerHandoffService, useValue: ownerHandoffService },
        { provide: GitHubClient, useValue: gitHubClient },
        { provide: YouTrackClient, useValue: youTrackClient },
        { provide: TelegramNotifier, useValue: telegramNotifier },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(PullRequestPublisher);
    incidentsStore = moduleFixture.get(IncidentsStore);
  });

  afterEach(async () => {
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('a fix that is published', () => {
    it('should check the diff, push the branch, then open the pull request from the subject of the commit', async () => {
      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(worktreeService.diffAgainstBase).toHaveBeenCalledWith(target, BRANCH);
      expect(worktreeService.push).toHaveBeenCalledWith(target, BRANCH);
      expect(worktreeService.diffAgainstBase.mock.invocationCallOrder[0]).toBeLessThan(
        worktreeService.push.mock.invocationCallOrder[0] ?? 0
      );
      expect(worktreeService.push.mock.invocationCallOrder[0]).toBeLessThan(
        gitHubClient.createPullRequest.mock.invocationCallOrder[0] ?? 0
      );
      expect(gitHubClient.createPullRequest).toHaveBeenCalledWith(
        { owner: 'acme', repo: 'shop' },
        {
          title: 'fix(order): default the total of an empty cart',
          head: BRANCH,
          base: 'main',
          body: [
            'The total of an empty cart is 0.',
            'Files: `src/order.ts`',
            'Ticket: [SHOP-12](https://tracker.example/issue/SHOP-12)',
            'Fixed by: claude-code (claude-sonnet-5-5)'
          ].join('\n\n'),
          draft: false
        }
      );
    });

    it('should record the pull request in the journal and keep the other fields of the fix', async () => {
      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(await fixRecord()).toMatchObject({
        status: 'pull_request',
        pullRequest: { number: 7, url: 'https://github.com/acme/shop/pull/7' },
        commit: '0123456789abcdef',
        branch: BRANCH
      });
    });

    it('should comment the pull request on the ticket, set the stage Review and tell the owner', async () => {
      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(youTrackClient.createComment).toHaveBeenCalledWith(
        'SHOP-12',
        `Pull request #7 of the branch \`${BRANCH}\` waits for review: https://github.com/acme/shop/pull/7`
      );
      expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-12', 'Stage', 'Review');
      expect(telegramNotifier.send).toHaveBeenCalledWith(
        'shop',
        'Fix of SHOP-12 is in pull request #7, waits for review\nhttps://github.com/acme/shop/pull/7\nhttps://tracker.example/issue/SHOP-12'
      );
      expect(ownerHandoffService.askOwner).not.toHaveBeenCalled();
    });

    it('should open a draft when the target asks for one', async () => {
      await subjectUnderTest.publish(targetOf({ draft: true }), incident.fingerprint);

      expect(gitHubClient.createPullRequest).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ draft: true }));
    });

    it('should still record the pull request and tell the owner when the tracker fails', async () => {
      youTrackClient.createComment.mockRejectedValue(new Error('YouTrack answered 503'));

      await subjectUnderTest.publish(target, incident.fingerprint);

      expect((await fixRecord())?.status).toBe('pull_request');
      expect(telegramNotifier.send).toHaveBeenCalledTimes(1);
    });

    it('should publish one fix once when the pipeline and the poll ask at the same time', async () => {
      await Promise.all([subjectUnderTest.publish(target, incident.fingerprint), subjectUnderTest.publish(target, incident.fingerprint)]);

      expect(worktreeService.push).toHaveBeenCalledTimes(1);
      expect(gitHubClient.createPullRequest).toHaveBeenCalledTimes(1);
    });
  });

  describe('nothing to publish', () => {
    it('should leave alone a target that does not publish', async () => {
      await subjectUnderTest.publish(targetOf(undefined), incident.fingerprint);

      expect(worktreeService.diffAgainstBase).not.toHaveBeenCalled();
    });

    it('should leave alone a fix that is not committed, an incident without a ticket and an unknown fingerprint', async () => {
      await journal({ ...incident, fix: { ...(incident.fix as NonNullable<IIncident['fix']>), status: 'pull_request' as never } });
      await subjectUnderTest.publish(target, incident.fingerprint);
      await subjectUnderTest.publish(target, 'nope');

      expect(worktreeService.diffAgainstBase).not.toHaveBeenCalled();
    });

    it('should leave alone a committed fix of an incident without a ticket', async () => {
      await journal({ ...incident, ticketId: undefined });

      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(worktreeService.diffAgainstBase).not.toHaveBeenCalled();
    });
  });

  describe('a fix that waits for the owner', () => {
    it('should not push lines that look like personal data, naming the place and never the line', async () => {
      worktreeService.diffAgainstBase.mockResolvedValue({
        diff: [
          'diff --git a/src/order.spec.ts b/src/order.spec.ts',
          '+++ b/src/order.spec.ts',
          '@@ -0,0 +4 @@',
          "+const mail = 'jane.doe@example.org';"
        ].join('\n'),
        files: ['src/order.spec.ts']
      });

      await subjectUnderTest.publish(target, incident.fingerprint);

      const reason = 'lines the fix adds look like personal data or secrets, not pushed: src/order.spec.ts:4';

      expect(worktreeService.push).not.toHaveBeenCalled();
      expect(await fixRecord()).toMatchObject({ status: 'needs_owner', reason });
      expect(ownerHandoffService.askOwner).toHaveBeenCalledWith(target, expect.objectContaining({ ticketId: 'SHOP-12' }), reason);
      expect(JSON.stringify(ownerHandoffService.askOwner.mock.calls)).not.toContain('jane.doe');
    });

    it('should hand over a fix whose branch is gone, without a repeat', async () => {
      worktreeService.hasBranch.mockResolvedValue(false);

      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(worktreeService.push).not.toHaveBeenCalled();
      expect(await fixRecord()).toMatchObject({
        status: 'needs_owner',
        reason: 'the branch of the fix is gone from the repository: nothing to push'
      });
      expect((await fixRecord())?.publishAttempts).toBeUndefined();
    });
  });

  describe('a failed attempt', () => {
    it('should count a refused push, keep the fix committed for the next poll and not bother the owner', async () => {
      worktreeService.push.mockRejectedValue(new Error('git push ended with code 1: hook refused'));

      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(await fixRecord()).toMatchObject({ status: 'committed', publishAttempts: 1 });
      expect(gitHubClient.createPullRequest).not.toHaveBeenCalled();
      expect(ownerHandoffService.askOwner).not.toHaveBeenCalled();
      expect(telegramNotifier.send).not.toHaveBeenCalled();
    });

    it('should count a refusal of GitHub the same way', async () => {
      gitHubClient.createPullRequest.mockRejectedValue(new Error('GitHub answered 403 to POST /repos/acme/shop/pulls'));

      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(await fixRecord()).toMatchObject({ status: 'committed', publishAttempts: 1 });
    });

    it('should hand the fix to the owner on the third failed attempt, not before', async () => {
      worktreeService.push.mockRejectedValue(new Error('git push ended with code 1: hook refused'));

      await subjectUnderTest.publish(target, incident.fingerprint);
      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(await fixRecord()).toMatchObject({ status: 'committed', publishAttempts: 2 });
      expect(ownerHandoffService.askOwner).not.toHaveBeenCalled();

      await subjectUnderTest.publish(target, incident.fingerprint);

      const reason = 'the push or the pull request failed 3 times: git push ended with code 1: hook refused';

      expect(await fixRecord()).toMatchObject({ status: 'needs_owner', publishAttempts: 3, reason });
      expect(ownerHandoffService.askOwner).toHaveBeenCalledWith(target, expect.objectContaining({ ticketId: 'SHOP-12' }), reason);
    });

    it('should count an origin that is not on GitHub as a failed attempt', async () => {
      worktreeService.findOrigin.mockResolvedValue('git@gitlab.example:acme/shop.git');

      await subjectUnderTest.publish(target, incident.fingerprint);

      expect(await fixRecord()).toMatchObject({ status: 'committed', publishAttempts: 1 });
      expect(gitHubClient.createPullRequest).not.toHaveBeenCalled();
    });
  });
});
