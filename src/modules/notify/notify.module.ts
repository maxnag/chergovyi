import { Module } from '@nestjs/common';

import { TelegramNotifier } from './services/telegram.notifier.js';

/**
 * Messages to the owner
 */
@Module({
  providers: [TelegramNotifier],
  exports: [TelegramNotifier]
})
export class NotifyModule {}
