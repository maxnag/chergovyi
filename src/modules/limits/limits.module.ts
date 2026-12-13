import { Module } from '@nestjs/common';

import { LimitsService } from './services/limits.service.js';

/**
 * Brakes on the agent
 */
@Module({
  providers: [LimitsService],
  exports: [LimitsService]
})
export class LimitsModule {}
