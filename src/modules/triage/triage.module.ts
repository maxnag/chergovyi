import { Module } from '@nestjs/common';

import { AgentModule } from '../agent/agent.module.js';
import { TriageAgent } from './services/triage.agent.js';

/**
 * Sorting of incidents by the agent
 */
@Module({
  imports: [AgentModule],
  providers: [TriageAgent],
  exports: [TriageAgent]
})
export class TriageModule {}
