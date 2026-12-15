import { Module } from '@nestjs/common';

import { FixModule } from '../fix/fix.module.js';
import { HealthModule } from '../health/health.module.js';
import { IncidentsModule } from '../incidents/incidents.module.js';
import { LimitsModule } from '../limits/limits.module.js';
import { NotifyModule } from '../notify/notify.module.js';
import { TicketsModule } from '../tickets/tickets.module.js';
import { DeployTicketsService } from './services/deploy-tickets.service.js';
import { DeployRunner } from './services/deploy.runner.js';
import { DeployScheduler } from './services/deploy.scheduler.js';
import { DeploysStore } from './services/deploys.store.js';
import { ProjectCopyService } from './services/project-copy.service.js';

/**
 * Deployments of the releases that carry merged fixes, their start phase and their rollback
 */
@Module({
  imports: [FixModule, HealthModule, IncidentsModule, LimitsModule, NotifyModule, TicketsModule],
  providers: [DeploysStore, ProjectCopyService, DeployRunner, DeployTicketsService, DeployScheduler],
  exports: [DeployScheduler, DeployTicketsService]
})
export class DeployModule {}
