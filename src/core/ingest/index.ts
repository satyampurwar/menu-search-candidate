import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getConfig, PROJECT_ROOT } from '../config.js';
import { parseVectorLiteral, toVectorLiteral, type Pool } from '../db/pool.js';
import type { Embedder } from '../embeddings/embedder.js';
import { buildTenantRestaurants, type BuiltRestaurant } from './build.js';
import { discoverTenantFiles, parseDocument } from './discover.js';
import { closeOcr } from './parsers/ocr.js';
import type { ParsedDocument } from './types.js';

export const SEED_DIR = join(PROJECT_ROOT, 'seed');

interface TenantsFile {
  tenants: Array<{ id: string; name: string; timezone?: string; users: string[] }>;
}

export interface IngestOptions {
  seedDir?: string;
  /** Re-ingest even when no source file changed. */
  force?: boolean;
  /** Restrict to one tenant. */
  tenantId?: string;
  log?: (msg: string) => void;
}

export interface TenantIngestReport {
  tenantId: string;
  skipped: boolean;
  documents: Array<{ path: string; extraction: string; restaurants: number; items: number }>;
  restaurants: number;
  items: number;
  embedded: number;
  reusedEmbeddings: number;
}

export async function ingestAll(pool: Pool, embedder: Embedder, opts: IngestOptions = {}): Promise<TenantIngestReport[]> {
  const cfg = getConfig();
  const seedDir = opts.seedDir ?? SEED_DIR;
  const log = opts.log ?? (() => undefined);
  const tenantsFile = JSON.parse(readFileSync(`${seedDir}/tenants.json`, 'utf8')) as TenantsFile;

  await upsertTenants(pool, tenantsFile, cfg.DEFAULT_TIMEZONE, cfg.DEMO_USER_ID);

  const reports: TenantIngestReport[] = [];
  try {
    for (const { tenantId, files } of discoverTenantFiles(`${seedDir}/menus`)) {
      if (opts.tenantId && opts.tenantId !== tenantId) continue;
      if (!tenantsFile.tenants.some((t) => t.id === tenantId)) {
        log(`skip ${tenantId}: not declared in tenants.json`);
        continue;
      }
      reports.push(await ingestTenant(pool, embedder, tenantId, files, seedDir, opts.force ?? false, log));
    }
  } finally {
    await closeOcr();
  }
  return reports;
}

async function upsertTenants(pool: Pool, file: TenantsFile, defaultTz: string, demoUser: string): Promise<void> {
  for (const t of file.tenants) {
    await pool.query(
      `INSERT INTO tenants (id, name, timezone) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone`,
      [t.id, t.name, t.timezone ?? defaultTz],
    );
    const users: Array<[userId: string, role: string]> = t.users.map((u) => [u, 'member']);
    if (demoUser) users.push([demoUser, 'demo']);
    for (const [userId, role] of users) {
      await pool.query(
        `INSERT INTO tenant_users (tenant_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [t.id, userId, role],
      );
    }
  }
}

async function ingestTenant(
  pool: Pool,
  embedder: Embedder,
  tenantId: string,
  files: string[],
  seedDir: string,
  force: boolean,
  log: (msg: string) => void,
): Promise<TenantIngestReport> {
  const known = await pool.query<{ path: string; sha256: string }>(
    'SELECT path, sha256 FROM source_documents WHERE tenant_id = $1',
    [tenantId],
  );
  const staleModel = await pool.query(
    `SELECT 1 FROM menu_items WHERE tenant_id = $1 AND embedding_model IS DISTINCT FROM $2 LIMIT 1`,
    [tenantId, embedder.modelTag],
  );

  const docs: ParsedDocument[] = [];
  for (const f of files) {
    const doc = await parseDocument(f, `${seedDir}/menus`);
    const items = doc.restaurants.reduce((n, r) => n + r.items.length, 0);
    log(`  ${doc.path}: ${doc.restaurants.length} restaurant(s), ${items} item(s)${doc.extraction === 'ocr' ? ' [OCR]' : ''}`);
    docs.push(doc);
  }

  const unchanged =
    !force &&
    staleModel.rowCount === 0 &&
    known.rowCount === docs.length &&
    docs.every((d) => known.rows.some((k) => k.path === d.path && k.sha256 === d.sha256));

  const report: TenantIngestReport = {
    tenantId,
    skipped: unchanged,
    documents: docs.map((d) => ({
      path: d.path,
      extraction: d.extraction,
      restaurants: d.restaurants.length,
      items: d.restaurants.reduce((n, r) => n + r.items.length, 0),
    })),
    restaurants: 0,
    items: 0,
    embedded: 0,
    reusedEmbeddings: 0,
  };
  if (unchanged) {
    log(`${tenantId}: unchanged, skipped`);
    return report;
  }

  const restaurants = buildTenantRestaurants(docs);
  const vectors = await embedChanged(pool, embedder, tenantId, restaurants, report);
  await writeTenant(pool, tenantId, docs, restaurants, vectors, embedder.modelTag);

  report.restaurants = restaurants.length;
  report.items = restaurants.reduce((n, r) => n + r.items.length, 0);
  log(
    `${tenantId}: ${report.restaurants} restaurants, ${report.items} items, ` +
      `${report.embedded} embedded, ${report.reusedEmbeddings} reused`,
  );
  return report;
}

/** Embeds only chunk texts whose hash has no vector yet for the current model. */
async function embedChanged(
  pool: Pool,
  embedder: Embedder,
  tenantId: string,
  restaurants: BuiltRestaurant[],
  report: TenantIngestReport,
): Promise<Map<string, number[]>> {
  const existing = await pool.query<{ sha: string; embedding: string }>(
    `SELECT chunk_sha AS sha, embedding::text AS embedding FROM menu_items
       WHERE tenant_id = $1 AND embedding_model = $2 AND embedding IS NOT NULL
     UNION ALL
     SELECT profile_sha AS sha, profile_embedding::text AS embedding FROM restaurants
       WHERE tenant_id = $1 AND embedding_model = $2 AND profile_embedding IS NOT NULL`,
    [tenantId, embedder.modelTag],
  );
  const vectors = new Map<string, number[]>();
  for (const row of existing.rows) vectors.set(row.sha, parseVectorLiteral(row.embedding));

  const todo = new Map<string, string>();
  for (const r of restaurants) {
    if (!vectors.has(r.profileSha)) todo.set(r.profileSha, r.profileText);
    for (const i of r.items) if (!vectors.has(i.chunkSha)) todo.set(i.chunkSha, i.chunkText);
  }
  report.reusedEmbeddings = restaurants.reduce((n, r) => n + 1 + r.items.length, 0) - todo.size;

  const shas = [...todo.keys()];
  if (shas.length > 0) {
    const embedded = await embedder.embed(shas.map((s) => todo.get(s)!));
    shas.forEach((s, idx) => vectors.set(s, embedded[idx]!));
  }
  report.embedded = shas.length;
  return vectors;
}

/** Replaces the tenant's catalogue atomically: readers see the old or the new menus, never a mix. */
async function writeTenant(
  pool: Pool,
  tenantId: string,
  docs: ParsedDocument[],
  restaurants: BuiltRestaurant[],
  vectors: Map<string, number[]>,
  modelTag: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const docIds = new Map<string, string>();
    for (const d of docs) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO source_documents (tenant_id, path, format, sha256, extraction, ingested_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (tenant_id, path) DO UPDATE
           SET format = EXCLUDED.format, sha256 = EXCLUDED.sha256, extraction = EXCLUDED.extraction, ingested_at = now()
         RETURNING id`,
        [tenantId, d.path, d.format, d.sha256, d.extraction],
      );
      docIds.set(d.path, res.rows[0]!.id);
    }
    await client.query(`DELETE FROM source_documents WHERE tenant_id = $1 AND NOT (path = ANY($2))`, [
      tenantId,
      docs.map((d) => d.path),
    ]);

    await client.query('DELETE FROM menu_items WHERE tenant_id = $1', [tenantId]);
    await client.query(`DELETE FROM restaurants WHERE tenant_id = $1 AND NOT (name_norm = ANY($2))`, [
      tenantId,
      restaurants.map((r) => r.nameNorm),
    ]);

    for (const r of restaurants) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO restaurants (tenant_id, name, name_norm, name_search, address, neighborhood, hours_raw, hours,
                                  cuisine, typical_pp_cents, min_price_cents, max_price_cents, source_paths,
                                  profile_text, profile_sha, profile_embedding, embedding_model, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::vector,$17, now())
         ON CONFLICT (tenant_id, name_norm) DO UPDATE SET
           name = EXCLUDED.name, name_search = EXCLUDED.name_search, address = EXCLUDED.address,
           neighborhood = EXCLUDED.neighborhood, hours_raw = EXCLUDED.hours_raw, hours = EXCLUDED.hours,
           cuisine = EXCLUDED.cuisine, typical_pp_cents = EXCLUDED.typical_pp_cents,
           min_price_cents = EXCLUDED.min_price_cents, max_price_cents = EXCLUDED.max_price_cents,
           source_paths = EXCLUDED.source_paths, profile_text = EXCLUDED.profile_text,
           profile_sha = EXCLUDED.profile_sha, profile_embedding = EXCLUDED.profile_embedding,
           embedding_model = EXCLUDED.embedding_model, updated_at = now()
         RETURNING id`,
        [
          tenantId, r.name, r.nameNorm, r.nameSearch, r.address, r.neighborhood, r.hoursRaw,
          r.hours ? JSON.stringify(r.hours) : null, r.cuisine, r.typicalPpCents, r.minPriceCents,
          r.maxPriceCents, r.sourcePaths, r.profileText, r.profileSha,
          toVectorLiteral(vectors.get(r.profileSha)!), modelTag,
        ],
      );
      const restaurantId = res.rows[0]!.id;
      for (const i of r.items) {
        await client.query(
          `INSERT INTO menu_items (tenant_id, restaurant_id, source_document_id, name, name_search, description,
                                   price_cents, price_raw, category, dietary, chunk_text, chunk_sha, embedding, embedding_model)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::vector,$14)`,
          [
            tenantId, restaurantId, docIds.get(i.sourcePath) ?? null, i.name, i.nameSearch, i.description,
            i.priceCents, i.priceRaw, i.category, i.dietary, i.chunkText, i.chunkSha,
            toVectorLiteral(vectors.get(i.chunkSha)!), modelTag,
          ],
        );
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
