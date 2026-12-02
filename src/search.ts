import { assertMember } from './core/auth.js';
import { getAppPool } from './core/db/pool.js';
import { OpenRouterEmbedder } from './core/embeddings/openrouterEmbedder.js';
import { QueryEmbedder } from './core/embeddings/queryEmbedder.js';
import { retrieve, type RetrieveDeps } from './core/retrieval/retrieve.js';
import type { Result, SearchOptions } from './types.js';

let deps: RetrieveDeps | undefined;

function defaultDeps(): RetrieveDeps {
  if (!deps) {
    const pool = getAppPool();
    deps = { pool, queryEmbedder: new QueryEmbedder(new OpenRouterEmbedder(), pool) };
  }
  return deps;
}

/**
 * Rank restaurants for one end user's query, within one tenant.
 *
 * This is the function the eval harness calls. It runs the same retrieval as
 * POST /api/search, without the HTTP layer and without any LLM call.
 */
export async function search(
  tenantId: string,
  userId: string,
  query: string,
  options: SearchOptions = {},
): Promise<Result[]> {
  const d = defaultDeps();
  await assertMember(d.pool, tenantId, userId);
  const { results } = await retrieve(d, tenantId, query, { at: options.at, limit: options.limit });
  return results.map((r) => ({
    restaurantId: r.restaurantId,
    name: r.name,
    score: r.score,
    matched: r.items.map((i) => i.name),
  }));
}
