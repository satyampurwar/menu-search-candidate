import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { AppConfig } from '../../core/config.js';
import { createPool, type Pool } from '../../core/db/pool.js';
import { APP_CONFIG, APP_POOL, OWNER_POOL } from '../tokens.js';

/** Lazily created so the request path never holds owner credentials unless an admin ingests. */
@Injectable()
export class OwnerPoolProvider {
  private pool: Pool | undefined;

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  get(): Pool {
    this.pool ??= createPool(this.cfg.DATABASE_URL);
    return this.pool;
  }

  async close(): Promise<void> {
    await this.pool?.end();
  }
}

@Injectable()
export class DatabaseLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Database');

  constructor(
    @Inject(APP_POOL) private readonly pool: Pool,
    @Inject(OWNER_POOL) private readonly owner: OwnerPoolProvider,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Refuses to start when the configured embedding size does not match the vector columns. */
  async onApplicationBootstrap(): Promise<void> {
    const res = await this.pool.query<{ dims: number }>(
      `SELECT atttypmod AS dims FROM pg_attribute
       WHERE attrelid = 'menu_items'::regclass AND attname = 'embedding'`,
    );
    const dims = res.rows[0]?.dims;
    if (dims !== this.cfg.EMBEDDINGS_DIMENSIONS) {
      throw new Error(
        `EMBEDDINGS_DIMENSIONS=${this.cfg.EMBEDDINGS_DIMENSIONS} but menu_items.embedding is vector(${dims}). ` +
          'Run npm run migrate, or align the config with the schema.',
      );
    }
    this.log.log(`connected; embeddings ${this.cfg.EMBEDDINGS_MODEL} @ ${dims} dims`);
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.pool.end(), this.owner.close()]);
  }
}

@Global()
@Module({
  providers: [
    {
      provide: APP_POOL,
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => createPool(cfg.APP_DATABASE_URL),
    },
    OwnerPoolProvider,
    { provide: OWNER_POOL, useExisting: OwnerPoolProvider },
    DatabaseLifecycle,
  ],
  exports: [APP_POOL, OWNER_POOL],
})
export class DatabaseModule {}
