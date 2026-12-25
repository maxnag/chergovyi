import { Module } from '@nestjs/common';

import { AgentModule } from '../agent/agent.module.js';
import { DeployModule } from '../deploy/deploy.module.js';
import { FixModule } from '../fix/fix.module.js';
import { GitHubModule } from '../github/git-hub.module.js';
import { HealthModule } from '../health/health.module.js';
import { IncidentsModule } from '../incidents/incidents.module.js';
import { LimitsModule } from '../limits/limits.module.js';
import { LokiModule } from '../loki/loki.module.js';
import { NotifyModule } from '../notify/notify.module.js';
import { PreflightModule } from '../preflight/preflight.module.js';
import { TargetsModule } from '../targets/targets.module.js';
import { TicketsModule } from '../tickets/tickets.module.js';
import { TriageModule } from '../triage/triage.module.js';
import { AgentReadinessService } from './services/agent-readiness.service.js';
import { FixScheduler } from './services/fix.scheduler.js';
import { PullRequestWatcher } from './services/pull-request.watcher.js';
import { WatcherOrchestrator } from './services/watcher.orchestrator.js';

/**
 * The loop of the watcher
 */
@Module({
  imports: [
    PreflightModule,
    AgentModule,
    TargetsModule,
    LokiModule,
    HealthModule,
    IncidentsModule,
    LimitsModule,
    TriageModule,
    TicketsModule,
    NotifyModule,
    FixModule,
    GitHubModule,
    DeployModule
  ],
  providers: [WatcherOrchestrator, AgentReadinessService, FixScheduler, PullRequestWatcher]
})
export class WatcherModule {}
