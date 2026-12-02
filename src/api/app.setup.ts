import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PROJECT_ROOT } from '../core/config.js';
import { HttpErrorFilter } from './common/http-error.filter.js';
import { LoggingInterceptor } from './common/logging.interceptor.js';

/** Shared by main.ts and the e2e tests so both run the same middleware stack. */
export function configureApp(app: NestExpressApplication): NestExpressApplication {
  app.useGlobalFilters(new HttpErrorFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());
  app.useBodyParser('json', { limit: '16kb' });
  app.useStaticAssets(join(PROJECT_ROOT, 'public'));
  app.enableShutdownHooks();

  const doc = new DocumentBuilder()
    .setTitle('Menu search API')
    .setDescription('Tenant-scoped RAG search over restaurant menus.')
    .setVersion('1.0')
    .build();
  SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, doc));
  return app;
}
