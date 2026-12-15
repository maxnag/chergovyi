import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import 'reflect-metadata';

import { createConfigModule } from '../config/config-module.factory.js';
import { DeploysStore } from '../modules/deploy/services/deploys.store.js';

/**
 * Module of the command: the journal of deployments only
 */
@Module({ imports: [createConfigModule()], providers: [DeploysStore] })
class DeployResumeModule {}

/**
 * Let the watcher deploy a target again after a rollback: `pnpm deploy:resume <target>`. The owner's command; the
 * watcher never runs it
 *
 * @returns {Promise<void>}
 */
async function main(): Promise<void> {
  const targetName = process.argv[2];

  if (!targetName) {
    process.stderr.write('Usage: pnpm deploy:resume <target>\n');
    process.exitCode = 1;

    return;
  }

  const app = await NestFactory.createApplicationContext(DeployResumeModule, { logger: ['error', 'warn'] });

  try {
    const store = app.get(DeploysStore);
    const record = await store.findOne(targetName);

    if (!record?.stopped) {
      process.stdout.write(`Deployments of ${targetName} are not stopped\n`);

      return;
    }

    await store.update(targetName, { stopped: false });
    process.stdout.write(
      `Deployments of ${targetName} go on: the last one ended ${record.status} (${record.tag} → ${record.previousRef})\n`
    );
  } finally {
    await app.close();
  }
}

await main();
