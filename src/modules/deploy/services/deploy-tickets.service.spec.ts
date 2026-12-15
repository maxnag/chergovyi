import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { deployTargetFixture } from '../../../../test/fixtures/deploy-target.fixture.js';
import { incidentFixture } from '../../../../test/fixtures/incident.fixture.js';
import { OwnerHandoffService } from '../../fix/services/owner-handoff.service.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import type { ITicketedIncident } from '../interfaces/ticketed-incident.interface.js';
import type { IDeployRecord } from '../schemas/deploy-record.schema.js';
import { DeployTicketsService } from './deploy-tickets.service.js';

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
    commit: 'c130',
    previousVersion: '1.2.0',
    previousRef: 'v1.2.0',
    fingerprints: ['f1', 'f2'],
    startedAt: '2026-01-02T10:00:00.000Z',
    stopped: false,
    ...changes
  };
}

describe('DeployTicketsService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: DeployTicketsService;
  let ownerHandoffService: DeepMocked<OwnerHandoffService>;
  let youTrackClient: DeepMocked<YouTrackClient>;
  let telegramNotifier: DeepMocked<TelegramNotifier>;
  const target = deployTargetFixture();
  const incidents: ITicketedIncident[] = [
    { ...incidentFixture({ fingerprint: 'f1' }), ticketId: 'SHOP-1' },
    { ...incidentFixture({ fingerprint: 'f2' }), ticketId: 'SHOP-2' }
  ];

  /**
   * The text of the only message sent
   *
   * @returns {string}
   */
  function message(): string {
    expect(telegramNotifier.send).toHaveBeenCalledTimes(1);

    return telegramNotifier.send.mock.calls[0]?.[1] ?? '';
  }

  beforeEach(async () => {
    ownerHandoffService = createMock<OwnerHandoffService>();
    youTrackClient = createMock<YouTrackClient>();
    youTrackClient.linkOf.mockImplementation(id => `https://tracker.example/issue/${id}`);
    telegramNotifier = createMock<TelegramNotifier>();
    moduleFixture = await Test.createTestingModule({
      providers: [
        DeployTicketsService,
        { provide: OwnerHandoffService, useValue: ownerHandoffService },
        { provide: YouTrackClient, useValue: youTrackClient },
        { provide: TelegramNotifier, useValue: telegramNotifier }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(DeployTicketsService);
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should hand every fix of a refused release to the owner with the reason', async () => {
    await subjectUnderTest.askOwner(target, incidents, 'merged, but v1.3.0 is not deployed by itself: it changes a migration');

    expect(ownerHandoffService.askOwner).toHaveBeenCalledTimes(2);
    expect(ownerHandoffService.askOwner).toHaveBeenCalledWith(
      target,
      incidents[0],
      'merged, but v1.3.0 is not deployed by itself: it changes a migration'
    );
  });

  describe('clearOwnerHold', () => {
    it('should take the tag needs-owner off every ticket, without a message', async () => {
      await subjectUnderTest.clearOwnerHold(target, incidents);

      expect(youTrackClient.removeTag.mock.calls).toEqual([
        ['SHOP-1', '6-4'],
        ['SHOP-2', '6-4']
      ]);
      expect(telegramNotifier.send).not.toHaveBeenCalled();
    });

    it('should go on with the other tickets when the tracker fails', async () => {
      youTrackClient.removeTag.mockRejectedValueOnce(new Error('YouTrack answered 503'));

      await subjectUnderTest.clearOwnerHold(target, incidents);

      expect(youTrackClient.removeTag).toHaveBeenCalledTimes(2);
    });

    it('should do nothing when the target has no tag needs-owner', async () => {
      const withoutTag = { ...target, youTrack: { ...target.youTrack, tags: { ...target.youTrack.tags, needsOwner: undefined } } };

      await subjectUnderTest.clearOwnerHold(withoutTag, incidents);

      expect(youTrackClient.removeTag).not.toHaveBeenCalled();
    });
  });

  describe('reportStarted', () => {
    it('should move the tickets to Staging and tell the owner the version before', async () => {
      await subjectUnderTest.reportStarted(target, recordOf(), incidents);

      expect(youTrackClient.createComment).toHaveBeenCalledWith('SHOP-1', 'Deployed in v1.3.0: the start phase checks it.');
      expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-2', 'Stage', 'Staging');
      expect(message()).toBe(
        'Started on v1.3.0 (was v1.2.0): SHOP-1 https://tracker.example/issue/SHOP-1\nSHOP-2 https://tracker.example/issue/SHOP-2'
      );
    });

    it('should tell the stash and its branch in Telegram only, never in a ticket', async () => {
      await subjectUnderTest.reportStarted(
        target,
        recordOf({ previousVersion: undefined, stash: { message: 'chergovyi: before v1.3.0 (feature/cart)', branch: 'feature/cart' } }),
        incidents.slice(0, 1)
      );

      expect(message()).toBe(
        'Started on v1.3.0 (was no release): SHOP-1 https://tracker.example/issue/SHOP-1\nChanges of the folder are in git stash "chergovyi: before v1.3.0 (feature/cart)"; it stood on the branch feature/cart'
      );

      for (const [, text] of youTrackClient.createComment.mock.calls) {
        expect(text).not.toContain('stash');
      }
    });

    it('should name no branch for a stash of a detached folder', async () => {
      await subjectUnderTest.reportStarted(
        target,
        recordOf({ stash: { message: 'chergovyi: before v1.3.0 (abc)' } }),
        incidents.slice(0, 1)
      );

      expect(message()).toMatch(/git stash "chergovyi: before v1\.3\.0 \(abc\)"$/);
    });
  });

  it('should move the tickets to Done when the start phase passed', async () => {
    await subjectUnderTest.reportLive(target, recordOf(), incidents);

    expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-1', 'Stage', 'Done');
    expect(youTrackClient.createComment).toHaveBeenCalledWith(
      'SHOP-1',
      'v1.3.0 passed its start phase. A return of the error in this version or a newer one opens the ticket again.'
    );
    expect(message()).toMatch(/^v1\.3\.0 works: SHOP-1 /);
  });

  it('should move the tickets to Done and say the rollback is off when production left the release', async () => {
    await subjectUnderTest.reportSuperseded(target, recordOf(), incidents);

    expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-2', 'Stage', 'Done');
    expect(message()).toBe('Production left v1.3.0 for another version: rollback is off');
  });

  it('should move the tickets to Done when production already runs a version with the fixes', async () => {
    await subjectUnderTest.reportAlreadyRunning(target, 'v1.3.0', 'v1.4.0', incidents.slice(0, 1));

    expect(youTrackClient.createComment).toHaveBeenCalledWith(
      'SHOP-1',
      'Released in v1.3.0; production already runs v1.4.0. A return of the error opens the ticket again.'
    );
    expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-1', 'Stage', 'Done');
    expect(message()).toMatch(/^Production already runs v1\.4\.0, which carries SHOP-1 /);
  });

  describe('reportRolledBack', () => {
    it('should move the tickets to Develop with the tag rolled-back and the reason, and name the command that resumes', async () => {
      await subjectUnderTest.reportRolledBack(target, recordOf({ reason: 'health failed 2 times in a row' }), incidents, true);

      expect(youTrackClient.createComment).toHaveBeenCalledWith(
        'SHOP-1',
        'v1.3.0 was rolled back to v1.2.0: health failed 2 times in a row'
      );
      expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-1', 'Stage', 'Develop');
      expect(youTrackClient.addTag).toHaveBeenCalledWith('SHOP-2', '6-5');
      expect(message()).toBe(
        'v1.3.0 is rolled back to v1.2.0: health failed 2 times in a row\nDeployments of the target wait for pnpm deploy:resume shop'
      );
    });

    it('should say loudly that production does not answer when the rollback did not help', async () => {
      await subjectUnderTest.reportRolledBack(target, recordOf({ reason: 'no health' }), incidents, false);

      expect(message()).toMatch(/^PRODUCTION DOES NOT ANSWER, the rollback did not help: v1\.3\.0 → v1\.2\.0: no health\n/);
    });

    it('should quote at most 300 characters of the reason in the message, and all of it in the ticket', async () => {
      const reason = 'x'.repeat(400);

      await subjectUnderTest.reportRolledBack(target, recordOf({ reason }), incidents.slice(0, 1), true);

      expect(message().split('\n')[0]).toBe(`v1.3.0 is rolled back to v1.2.0: ${'x'.repeat(300)}`);
      expect(youTrackClient.createComment).toHaveBeenCalledWith('SHOP-1', `v1.3.0 was rolled back to v1.2.0: ${reason}`);
    });
  });

  describe('reportReturn', () => {
    it('should move the ticket to Develop and name the version the error came back in', async () => {
      const incident = {
        ...incidents[0],
        fix: { status: 'returned' as never, attempts: 1, startedAt: '2026-01-01T10:00:00.000Z', returnedVersion: '1.3.0' }
      } as ITicketedIncident;

      await subjectUnderTest.reportReturn(target, incident);

      expect(youTrackClient.createComment).toHaveBeenCalledWith('SHOP-1', 'The error came back in v1.3.0: the fix did not help.');
      expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-1', 'Stage', 'Develop');
      expect(youTrackClient.addTag).not.toHaveBeenCalled();
      expect(message()).toBe('The error of SHOP-1 came back in v1.3.0: the fix did not help\nhttps://tracker.example/issue/SHOP-1');
    });

    it('should say the line had no version', async () => {
      await subjectUnderTest.reportReturn(target, incidents[0] as ITicketedIncident);

      expect(message()).toBe(
        'The error of SHOP-1 came back in a line without a version: the fix did not help\nhttps://tracker.example/issue/SHOP-1'
      );
    });
  });

  it('should go on with the other tickets and still tell the owner when the tracker fails', async () => {
    youTrackClient.createComment.mockRejectedValueOnce(new Error('YouTrack answered 503'));

    await subjectUnderTest.reportLive(target, recordOf(), incidents);

    expect(youTrackClient.updateStage).toHaveBeenCalledTimes(1);
    expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-2', 'Stage', 'Done');
    expect(telegramNotifier.send).toHaveBeenCalledTimes(1);
  });
});
