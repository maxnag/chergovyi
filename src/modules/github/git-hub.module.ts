import { Module } from '@nestjs/common';

import { GitHubClient } from './services/git-hub.client.js';

/**
 * GitHub: pull requests of fixes
 */
@Module({
  providers: [GitHubClient],
  exports: [GitHubClient]
})
export class GitHubModule {}
