import type { Pool } from './db/pool.js';

export class ForbiddenTenantError extends Error {
  constructor(userId: string, tenantId: string) {
    super(`user ${userId} has no access to tenant ${tenantId}`);
    this.name = 'ForbiddenTenantError';
  }
}

export interface TenantSummary {
  id: string;
  name: string;
  role: string;
  restaurantCount: number;
}

export async function isMember(pool: Pool, tenantId: string, userId: string): Promise<boolean> {
  const res = await pool.query('SELECT 1 FROM tenant_users WHERE tenant_id = $1 AND user_id = $2', [tenantId, userId]);
  return (res.rowCount ?? 0) > 0;
}

export async function assertMember(pool: Pool, tenantId: string, userId: string): Promise<void> {
  if (!(await isMember(pool, tenantId, userId))) throw new ForbiddenTenantError(userId, tenantId);
}

/** Tenants the user may query. Counts are read per tenant under RLS. */
export async function tenantsForUser(pool: Pool, userId: string): Promise<TenantSummary[]> {
  const res = await pool.query<{ id: string; name: string; role: string }>(
    `SELECT t.id, t.name, tu.role FROM tenant_users tu JOIN tenants t ON t.id = tu.tenant_id
     WHERE tu.user_id = $1 ORDER BY t.name`,
    [userId],
  );
  const out: TenantSummary[] = [];
  for (const t of res.rows) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [t.id]);
      const c = await client.query<{ n: string }>('SELECT count(*) AS n FROM restaurants');
      await client.query('COMMIT');
      out.push({ ...t, restaurantCount: Number(c.rows[0]?.n ?? 0) });
    } finally {
      client.release();
    }
  }
  return out;
}
