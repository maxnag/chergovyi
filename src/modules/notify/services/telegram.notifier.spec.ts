import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Api } from 'grammy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { TelegramNotifier } from './telegram.notifier.js';

vi.mock('grammy', () => ({ Api: vi.fn() }));

describe('TelegramNotifier (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: TelegramNotifier;
  let sendMessage: ReturnType<typeof vi.fn>;

  /**
   * Build the notifier with the given settings
   *
   * @param {Readonly<Record<string, unknown>>} values
   *
   * @returns {Promise<void>}
   */
  async function build(values: Readonly<Record<string, unknown>>): Promise<void> {
    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ HTTP_TIMEOUT_MS: 5000, ...values }));
    moduleFixture = await Test.createTestingModule({
      providers: [TelegramNotifier, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(TelegramNotifier);
  }

  beforeEach(async () => {
    sendMessage = vi.fn().mockResolvedValue({});
    vi.mocked(Api).mockReset();
    vi.mocked(Api).mockImplementation(function api(this: { sendMessage: unknown }) {
      this.sendMessage = sendMessage;
    });
    await build({ TELEGRAM_BOT_TOKEN: 'fake-bot', TELEGRAM_CHAT_ID: '42' });
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should send a plain message headed by the target, without link previews', async () => {
    await subjectUnderTest.send('shop', 'code_bug: Payment fails');

    expect(sendMessage).toHaveBeenCalledWith('42', '[shop] code_bug: Payment fails', { link_preview_options: { is_disabled: true } });
    expect(Api).toHaveBeenCalledWith('fake-bot', { timeoutSeconds: 5 });
  });

  it('should clip a message at 4096 characters', async () => {
    await subjectUnderTest.send('shop', 'x'.repeat(5000));

    expect(sendMessage.mock.calls[0]?.[1] as string).toHaveLength(4096);
  });

  it('should drop a message when sending fails', async () => {
    sendMessage.mockRejectedValue(new Error('Forbidden: bot was blocked'));

    await expect(subjectUnderTest.send('shop', 'x')).resolves.toBeUndefined();
  });

  it('should drop a message without a chat', async () => {
    await moduleFixture.close();
    await build({ TELEGRAM_BOT_TOKEN: 'fake-bot' });

    await subjectUnderTest.send('shop', 'x');

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('should refuse a client without a token', async () => {
    await moduleFixture.close();
    await build({ TELEGRAM_CHAT_ID: '42' });

    expect(() => subjectUnderTest.client()).toThrow('TELEGRAM_BOT_TOKEN is not set');
  });
});
