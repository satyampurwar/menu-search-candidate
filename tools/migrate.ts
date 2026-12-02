/**
 * Applies db/migrations/*.sql in order, once each.
 *
 *   npm run migrate
 */
import { readdirSync, readFileSync } from 'node:fs';
import { getOwnerPool, closePools } from '../src/core/db/pool.js';

const DIR = new URL('../db/migrations/', import.meta.url);

const pool = getOwnerPool();
await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
  name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
)`);

const applied = new Set(
  (await pool.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name),
);

for (const file of readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) {
  if (applied.has(file)) continue;
  const sql = readFileSync(new URL(file, DIR), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    await client.query('COMMIT');
    console.log(`applied ${file}`);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(`failed ${file}`);
    throw err;
  } finally {
    client.release();
  }
}

console.log('migrations up to date');
await closePools();
