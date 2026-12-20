import { Module } from '@nestjs/common';

import { TargetsModule } from '../targets/targets.module.js';
import { HealthChecker } from './services/health.checker.js';
import { PartChecker } from './services/part.checker.js';

/**
 * Health checks of the targets
 */
@Module({
  imports: [TargetsModule],
  providers: [HealthChecker, PartChecker],
  exports: [HealthChecker, PartChecker]
})
export class HealthModule {}
