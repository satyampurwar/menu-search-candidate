import type { Pool, PoolClient } from './pool.js';

/**
 * Runs `fn` in a transaction scoped to one tenant. The RLS policies read
 * app.tenant_id, so rows of any other tenant are invisible inside `fn`.
 */
export async function withTenant<T>(
  pool: Pool,
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await client.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
