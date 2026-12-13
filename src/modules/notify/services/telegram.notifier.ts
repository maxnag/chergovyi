import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Api } from 'grammy';

import type { IEnv } from '../../../config/env.schema.js';

/**
 * Longest message Telegram takes
 *
 * @type {number}
 */
const MAX_MESSAGE_LENGTH = 4096;

/**
 * Milliseconds in a second — grammY takes its timeout in seconds
 *
 * @type {number}
 */
const MS_PER_SECOND = 1000;

/**
 * Sends messages through the watcher's own bot. It only sends: the watcher never reads the bot's updates
 */
@Injectable()
export class TelegramNotifier {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(TelegramNotifier.name);

  /**
   * Client of the bot, once made
   *
   * @var {Api | undefined}
   */
  private api: Api | undefined;

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Send a plain text message headed by the name of the target. A failed send is logged and dropped: a message is
   * never worth stopping the watcher
   *
   * @param {string} targetName
   * @param {string} text
   *
   * @returns {Promise<void>}
   */
  async send(targetName: string, text: string): Promise<void> {
    const chatId = this.configService.get('TELEGRAM_CHAT_ID', { infer: true });

    if (!chatId) {
      this.logger.warn({ message: 'TELEGRAM_CHAT_ID is not set, message dropped', target: targetName });

      return;
    }

    try {
      await this.client().sendMessage(chatId, `[${targetName}] ${text}`.slice(0, MAX_MESSAGE_LENGTH), {
        link_preview_options: { is_disabled: true }
      });
    } catch (error) {
      this.logger.warn({
        message: 'Telegram message failed',
        target: targetName,
        exception_type: (error as Error).name,
        error_message: (error as Error).message
      });
    }
  }

  /**
   * Client of the bot
   *
   * @throws {Error} When `TELEGRAM_BOT_TOKEN` is not set
   *
   * @returns {Api}
   */
  client(): Api {
    const token = this.configService.get('TELEGRAM_BOT_TOKEN', { infer: true });

    if (!token) {
      throw new Error('TELEGRAM_BOT_TOKEN is not set');
    }

    this.api ??= new Api(token, { timeoutSeconds: Math.ceil(this.configService.get('HTTP_TIMEOUT_MS', { infer: true }) / MS_PER_SECOND) });

    return this.api;
  }
}
