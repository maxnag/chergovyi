import { Module } from '@nestjs/common';

import { YouTrackClient } from './services/you-track.client.js';

/**
 * The ticket tracker
 */
@Module({
  providers: [YouTrackClient],
  exports: [YouTrackClient]
})
export class TicketsModule {}
