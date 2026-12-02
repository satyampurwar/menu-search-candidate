import { Controller, Get, Inject, Module, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AppConfig } from '../../core/config.js';
import type { Pool } from '../../core/db/pool.js';
import { APP_CONFIG, APP_POOL } from '../tokens.js';

@ApiTags('health')
@Controller('healthz')
export class HealthController {
  constructor(
    @Inject(APP_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Get()
  async check(): Promise<Record<string, unknown>> {
    try {
      await this.pool.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({ status: 'error', database: 'down' });
    }
    return {
      status: 'ok',
      database: 'up',
      openrouterKey: this.cfg.OPENROUTER_API_KEY ? 'configured' : 'missing',
      embeddings: `${this.cfg.EMBEDDINGS_MODEL}@${this.cfg.EMBEDDINGS_DIMENSIONS}`,
      chatModel: this.cfg.OPENROUTER_CHAT_MODEL,
    };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
