import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { LoggerModule, type Params } from 'nestjs-pino';
import 'reflect-metadata';

import { createConfigModule } from '../config/config-module.factory.js';
import type { IEnv } from '../config/env.schema.js';
import { loggerParams } from '../modules/logging/helpers/logger-params.helper.js';
import { NotifyModule } from '../modules/notify/notify.module.js';
import { TelegramNotifier } from '../modules/notify/services/telegram.notifier.js';

/**
 * Settings of the command's logger: stderr, stdout carries the answer
 *
 * @param {ConfigService<IEnv, true>} configService
 *
 * @returns {Params}
 */
function commandLoggerParams(configService: ConfigService<IEnv, true>): Params {
  return loggerParams(
    configService.get('LOG_LEVEL', { infer: true }),
    configService.get('NODE_ENV', { infer: true }) === 'development',
    true
  );
}

/**
 * Module of the command
 */
@Module({
  imports: [createConfigModule(), LoggerModule.forRootAsync({ inject: [ConfigService], useFactory: commandLoggerParams }), NotifyModule]
})
class TelegramChatIdModule {}

/**
 * Print the chats that wrote to the bot: write `/start` to the bot first, then copy the id into `TELEGRAM_CHAT_ID`
 *
 * @returns {Promise<void>}
 */
async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(TelegramChatIdModule, { logger: ['error', 'warn'] });

  try {
    const updates = await app.get(TelegramNotifier).client().getUpdates({ timeout: 0 });
    const chats = new Map(
      updates
        .map(update => update.message?.chat)
        .filter(chat => chat !== undefined)
        .map(chat => [chat.id, chat.type])
    );

    if (chats.size === 0) {
      process.stderr.write('No messages yet: write /start to the bot, then run this command again\n');
      process.exitCode = 1;

      return;
    }

    chats.forEach((type, id) => process.stdout.write(`${id}\t${type}\n`));
  } finally {
    await app.close();
  }
}

await main();
