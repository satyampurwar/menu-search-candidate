import { Module } from '@nestjs/common';
import type { AppConfig } from '../../core/config.js';
import type { Pool } from '../../core/db/pool.js';
import type { Embedder } from '../../core/embeddings/embedder.js';
import { OpenRouterEmbedder } from '../../core/embeddings/openrouterEmbedder.js';
import { QueryEmbedder } from '../../core/embeddings/queryEmbedder.js';
import { APP_CONFIG, APP_POOL, EMBEDDER } from '../tokens.js';

@Module({
  providers: [
    { provide: EMBEDDER, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => new OpenRouterEmbedder(cfg) },
    {
      provide: QueryEmbedder,
      inject: [EMBEDDER, APP_POOL],
      useFactory: (embedder: Embedder, pool: Pool) => new QueryEmbedder(embedder, pool),
    },
  ],
  exports: [EMBEDDER, QueryEmbedder],
})
export class EmbeddingsModule {}
