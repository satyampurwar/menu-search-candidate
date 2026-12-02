import { createHash } from 'node:crypto';
import { LRUCache } from 'lru-cache';
import { parseVectorLiteral, toVectorLiteral, type Pool } from '../db/pool.js';
import type { Embedder } from './embedder.js';
import { searchText } from '../menu/text.js';

/**
 * Query-time embedding with two cache levels: an in-process LRU, then the
 * shared query_embeddings table, so repeated queries skip the network call.
 */
export class QueryEmbedder {
  private readonly lru = new LRUCache<string, number[]>({ max: 5000, ttl: 60 * 60 * 1000 });

  constructor(
    private readonly embedder: Embedder,
    private readonly pool: Pool,
  ) {}

  get modelTag(): string {
    return this.embedder.modelTag;
  }

  async embedQuery(query: string, signal?: AbortSignal): Promise<number[]> {
    const normalized = searchText(query);
    const sha = createHash('sha256').update(normalized).digest('hex');
    const key = `${this.embedder.modelTag}:${sha}`;

    const hit = this.lru.get(key);
    if (hit) return hit;

    const row = await this.pool
      .query<{ embedding: string }>(
        'SELECT embedding::text AS embedding FROM query_embeddings WHERE model = $1 AND query_sha = $2',
        [this.embedder.modelTag, sha],
      )
      .catch(() => ({ rows: [] as Array<{ embedding: string }> }));
    if (row.rows[0]) {
      const v = parseVectorLiteral(row.rows[0].embedding);
      this.lru.set(key, v);
      return v;
    }

    const [v] = await this.embedder.embed([normalized], { signal });
    if (!v) throw new Error('embedder returned no vector');
    this.lru.set(key, v);
    void this.pool
      .query(
        `INSERT INTO query_embeddings (model, query_sha, embedding) VALUES ($1, $2, $3::vector)
         ON CONFLICT (model, query_sha) DO NOTHING`,
        [this.embedder.modelTag, sha, toVectorLiteral(v)],
      )
      .catch(() => undefined);
    return v;
  }
}
