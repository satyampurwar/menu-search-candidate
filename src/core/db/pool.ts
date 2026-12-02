import pg from 'pg';
import { getConfig } from '../config.js';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

export function createPool(connectionString: string): pg.Pool {
  // allowExitOnIdle lets CLI scripts (eval, ingest) exit without an explicit pool.end().
  return new pg.Pool({ connectionString, max: 10, allowExitOnIdle: true });
}

let appPool: pg.Pool | undefined;
let ownerPool: pg.Pool | undefined;

/** RLS-restricted pool for every read path. */
export function getAppPool(): pg.Pool {
  appPool ??= createPool(getConfig().APP_DATABASE_URL);
  return appPool;
}

/** Owner pool for migrations and ingestion. */
export function getOwnerPool(): pg.Pool {
  ownerPool ??= createPool(getConfig().DATABASE_URL);
  return ownerPool;
}

export async function closePools(): Promise<void> {
  await Promise.all([appPool?.end(), ownerPool?.end()]);
  appPool = undefined;
  ownerPool = undefined;
}

/** pgvector literal for a numeric vector. */
export function toVectorLiteral(v: ArrayLike<number>): string {
  return `[${Array.from(v).join(',')}]`;
}

export function parseVectorLiteral(s: string): number[] {
  return s
    .slice(1, -1)
    .split(',')
    .map((x) => Number(x));
}
