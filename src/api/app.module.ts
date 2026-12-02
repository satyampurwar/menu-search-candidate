import { Module } from '@nestjs/common';
import { AskModule } from './ask/ask.module.js';
import { ConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { IngestModule } from './ingest/ingest.module.js';
import { SearchModule } from './search/search.module.js';
import { TenantsModule } from './tenants/tenants.module.js';

@Module({
  imports: [ConfigModule, DatabaseModule, TenantsModule, SearchModule, AskModule, IngestModule, HealthModule],
})
export class AppModule {}
