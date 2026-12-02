import { Inject, Injectable, Module } from '@nestjs/common';
import type { Pool } from '../../core/db/pool.js';
import { QueryEmbedder } from '../../core/embeddings/queryEmbedder.js';
import { retrieve, type RetrieveDeps, type RetrieveOptions } from '../../core/retrieval/retrieve.js';
import type { RetrievalResult } from '../../core/retrieval/types.js';
import { EmbeddingsModule } from '../embeddings/embeddings.module.js';
import { APP_POOL } from '../tokens.js';

/** Thin DI wrapper: the eval harness and the API run the same core retrieve(). */
@Injectable()
export class RetrievalService {
  readonly deps: RetrieveDeps;

  constructor(@Inject(APP_POOL) pool: Pool, @Inject(QueryEmbedder) queryEmbedder: QueryEmbedder) {
    this.deps = { pool, queryEmbedder };
  }

  retrieve(tenantId: string, query: string, opts: RetrieveOptions): Promise<RetrievalResult> {
    return retrieve(this.deps, tenantId, query, opts);
  }
}

@Module({
  imports: [EmbeddingsModule],
  providers: [RetrievalService],
  exports: [RetrievalService],
})
export class RetrievalModule {}
