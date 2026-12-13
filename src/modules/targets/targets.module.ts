import { Module } from '@nestjs/common';

import { DiscoverService } from './services/discover.service.js';
import { TargetsService } from './services/targets.service.js';

/**
 * The projects the watcher looks after and their addresses
 */
@Module({
  providers: [TargetsService, DiscoverService],
  exports: [TargetsService, DiscoverService]
})
export class TargetsModule {}
