import { Module } from '@nestjs/common';

import { AgentModule } from '../agent/agent.module.js';
import { IncidentsModule } from '../incidents/incidents.module.js';
import { NotifyModule } from '../notify/notify.module.js';
import { TicketsModule } from '../tickets/tickets.module.js';
import { ChecksRunner } from './services/checks.runner.js';
import { FixAgent } from './services/fix.agent.js';
import { FixPipeline } from './services/fix.pipeline.js';
import { LibraryDocsClient } from './services/library-docs.client.js';
import { PlanAgent } from './services/plan.agent.js';
import { WorktreeService } from './services/worktree.service.js';

/**
 * Fixes of `code_bug` incidents in worktrees of their targets
 */
@Module({
  imports: [AgentModule, IncidentsModule, TicketsModule, NotifyModule],
  providers: [WorktreeService, ChecksRunner, LibraryDocsClient, PlanAgent, FixAgent, FixPipeline],
  exports: [FixPipeline, WorktreeService]
})
export class FixModule {}
