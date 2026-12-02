import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { getConfig } from '../core/config.js';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';

const cfg = getConfig();
const app = configureApp(await NestFactory.create<NestExpressApplication>(AppModule));
await app.listen(cfg.PORT);
Logger.log(`listening on http://localhost:${cfg.PORT}  (UI: /, API docs: /docs)`, 'Bootstrap');
