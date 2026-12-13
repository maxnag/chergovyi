import { Module } from '@nestjs/common';

import { TargetsModule } from '../targets/targets.module.js';
import { HealthChecker } from './services/health.checker.js';

/**
 * Health checks of the targets
 */
@Module({
  imports: [TargetsModule],
  providers: [HealthChecker],
  exports: [HealthChecker]
})
export class HealthModule {}
