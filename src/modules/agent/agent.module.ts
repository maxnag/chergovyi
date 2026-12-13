import { Module } from '@nestjs/common';

import type { IAgentRunner } from './interfaces/agent-runner.interface.js';
import { ClaudeCodeRunner } from './runners/claude-code/claude-code.runner.js';
import { AgentRunnersService } from './services/agent-runners.service.js';

/**
 * Runs of agent tasks: the runners and the choice of one for each task
 */
@Module({
  providers: [
    ClaudeCodeRunner,
    {
      provide: 'AGENT_RUNNERS',
      useFactory: (claudeCodeRunner: ClaudeCodeRunner): readonly IAgentRunner[] => [claudeCodeRunner],
      inject: [ClaudeCodeRunner]
    },
    AgentRunnersService
  ],
  exports: [AgentRunnersService]
})
export class AgentModule {}
