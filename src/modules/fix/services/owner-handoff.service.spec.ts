import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { incidentFixture } from '../../../../test/fixtures/incident.fixture.js';
import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import { OwnerHandoffService } from './owner-handoff.service.js';

describe('OwnerHandoffService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: OwnerHandoffService;
  let youTrackClient: DeepMocked<YouTrackClient>;
  let telegramNotifier: DeepMocked<TelegramNotifier>;
  const incident = { ...incidentFixture(), ticketId: 'SHOP-12' };
  const target = targetFixture('/srv/shop', {
    youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } }
  });

  beforeEach(async () => {
    youTrackClient = createMock<YouTrackClient>();
    youTrackClient.linkOf.mockImplementation(id => `https://tracker.example/issue/${id}`);
    telegramNotifier = createMock<TelegramNotifier>();
    moduleFixture = await Test.createTestingModule({
      providers: [
        OwnerHandoffService,
        { provide: YouTrackClient, useValue: youTrackClient },
        { provide: TelegramNotifier, useValue: telegramNotifier }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(OwnerHandoffService);
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should comment the reason, set the stage Review, add the tag needs-owner and tell the owner with the link', async () => {
    await subjectUnderTest.askOwner(target, incident, 'the checks fail');

    expect(youTrackClient.createComment).toHaveBeenCalledWith('SHOP-12', 'The fix waits for the owner: the checks fail');
    expect(youTrackClient.updateStage).toHaveBeenCalledWith('SHOP', 'SHOP-12', 'Stage', 'Review');
    expect(youTrackClient.addTag).toHaveBeenCalledWith('SHOP-12', '6-4');
    expect(telegramNotifier.send).toHaveBeenCalledWith(
      'shop',
      'Fix of SHOP-12 waits for the owner: the checks fail\nhttps://tracker.example/issue/SHOP-12'
    );
  });

  it('should add no tag when the target names none', async () => {
    await subjectUnderTest.askOwner(targetFixture(), incident, 'the checks fail');

    expect(youTrackClient.addTag).not.toHaveBeenCalled();
  });

  it('should quote at most 300 characters of the reason in the message', async () => {
    await subjectUnderTest.askOwner(target, incident, 'x '.repeat(400));

    const text = telegramNotifier.send.mock.calls[0]?.[1] ?? '';

    expect(text.split('\n')[0]).toHaveLength('Fix of SHOP-12 waits for the owner: '.length + 300);
  });

  it('should still tell the owner when the tracker fails', async () => {
    youTrackClient.createComment.mockRejectedValue(new Error('YouTrack answered 503'));

    await subjectUnderTest.askOwner(target, incident, 'the checks fail');

    expect(telegramNotifier.send).toHaveBeenCalledTimes(1);
  });
});
