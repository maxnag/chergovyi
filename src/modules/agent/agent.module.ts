import { Module } from '@nestjs/common';

import { ClaudeRunner } from './services/claude.runner.js';

/**
 * Headless runs of Claude Code
 */
@Module({
  providers: [ClaudeRunner],
  exports: [ClaudeRunner]
})
export class AgentModule {}
