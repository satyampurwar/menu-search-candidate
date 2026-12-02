import { Global, Module } from '@nestjs/common';
import { getConfig } from '../../core/config.js';
import { APP_CONFIG } from '../tokens.js';

@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: () => getConfig() }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
