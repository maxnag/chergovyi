import { Module } from '@nestjs/common';

import { AgentModule } from '../agent/agent.module.js';
import { GitHubModule } from '../github/git-hub.module.js';
import { HealthModule } from '../health/health.module.js';
import { LokiModule } from '../loki/loki.module.js';
import { TargetsModule } from '../targets/targets.module.js';
import { TicketsModule } from '../tickets/tickets.module.js';
import { PreflightService } from './services/preflight.service.js';

/**
 * Checks before the watcher starts
 */
@Module({
  imports: [AgentModule, TargetsModule, LokiModule, HealthModule, TicketsModule, GitHubModule],
  providers: [PreflightService],
  exports: [PreflightService]
})
export class PreflightModule {}
