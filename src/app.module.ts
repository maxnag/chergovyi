import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerModule, type Params } from 'nestjs-pino';

import { createConfigModule } from './config/config-module.factory.js';
import type { IEnv } from './config/env.schema.js';
import { loggerParams } from './modules/logging/helpers/logger-params.helper.js';
import { WatcherModule } from './modules/watcher/watcher.module.js';

/**
 * Settings of the watcher's logger: JSON on stdout, readable lines in development
 *
 * @param {ConfigService<IEnv, true>} configService
 *
 * @returns {Params}
 */
function watcherLoggerParams(configService: ConfigService<IEnv, true>): Params {
  return loggerParams(configService.get('LOG_LEVEL', { infer: true }), configService.get('NODE_ENV', { infer: true }) === 'development');
}

/**
 * Root module of the watcher
 */
@Module({
  imports: [createConfigModule(), LoggerModule.forRootAsync({ inject: [ConfigService], useFactory: watcherLoggerParams }), WatcherModule]
})
export class AppModule {}
