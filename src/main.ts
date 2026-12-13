import { NestFactory } from '@nestjs/core';
import { Logger as PinoLogger } from 'nestjs-pino';
import 'reflect-metadata';

import { AppModule } from './app.module.js';

const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });

app.useLogger(app.get(PinoLogger));
app.enableShutdownHooks();
