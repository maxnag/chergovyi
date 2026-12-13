import { Module } from '@nestjs/common';

import { LokiCursorStore } from './services/loki-cursor.store.js';
import { LokiClient } from './services/loki.client.js';

/**
 * Reading the error lines of a target from Loki
 */
@Module({
  providers: [LokiClient, LokiCursorStore],
  exports: [LokiClient, LokiCursorStore]
})
export class LokiModule {}
