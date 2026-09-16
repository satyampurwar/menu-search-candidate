/**
 * Scores src/search.ts against seed/queries.jsonl.
 *
 *   npm run eval
 *
 * recall@5 for one query is (expected restaurants found in the top 5) divided
 * by (expected restaurants). The headline number is the mean across queries.
 *
 * Run this early and often. It is the only feedback in this repo that comes
 * from outside your own head.
 */

import { readFileSync } from 'node:fs';
import { search } from '../src/search.js';

interface EvalQuery {
  id: string;
  tenantId: string;
  userId: string;
  query: string;
  at: string;
  /** Restaurant names, as they appear in the source menus. */
  expect: string[];
}

const K = 3;

/**
 * Restaurants are matched by name, not by id, because you invent your own ids
 * when you ingest. Punctuation, case and spacing are ignored, so
 * "Bella Nonna's Trattoria" and "Bella Nonnas Trattoria" both count.
 */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const QUERIES: EvalQuery[] = readFileSync(new URL('../seed/queries.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter((line) => line.trim().length > 0)
  .map((line) => JSON.parse(line) as EvalQuery);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

/**
 * Which restaurant names are known to belong to which tenant, derived from the
 * eval set itself. A result carrying another tenant's restaurant is a leak, and
 * no ranking quality makes up for it.
 */
const NAMES_BY_TENANT = new Map<string, Set<string>>();
for (const q of QUERIES) {
  const set = NAMES_BY_TENANT.get(q.tenantId) ?? new Set<string>();
  for (const name of q.expect) set.add(normalizeName(name));
  NAMES_BY_TENANT.set(q.tenantId, set);
}

function foreignNames(tenantId: string, names: string[]): string[] {
  const foreign: string[] = [];
  for (const [otherTenant, owned] of NAMES_BY_TENANT) {
    if (otherTenant === tenantId) continue;
    for (const name of names) if (owned.has(name)) foreign.push(name);
  }
  return foreign;
}

async function main(): Promise<void> {
  const latencies: number[] = [];
  let recallTotal = 0;
  let failures = 0;
  let leaks = 0;

  console.log(`\n  recall@${K} over ${QUERIES.length} queries\n`);

  for (const q of QUERIES) {
    let results: Awaited<ReturnType<typeof search>> = [];
    let error: unknown = null;

    const started = performance.now();
    try {
      results = await search(q.tenantId, q.userId, q.query, { at: q.at, limit: K });
    } catch (err) {
      error = err;
      failures += 1;
    }
    latencies.push(performance.now() - started);

    const top = results.slice(0, K);
    const topNames = top.map((r) => normalizeName(r.name ?? ''));
    const hits = q.expect.filter((want) => topNames.includes(normalizeName(want)));
    const recall = q.expect.length === 0 ? 0 : hits.length / q.expect.length;
    recallTotal += recall;

    const mark = recall === 1 ? '✓' : recall > 0 ? '~' : '✗';
    console.log(
      `  ${q.id}  ${mark}  ${recall.toFixed(2)}  ${q.tenantId.padEnd(13)} ${q.query}`,
    );

    const foreign = foreignNames(q.tenantId, topNames);
    if (foreign.length > 0) {
      leaks += 1;
      console.log(`             LEAK: returned ${foreign.length} restaurant(s) belonging to another tenant`);
    }

    if (error) {
      console.log(`             threw: ${error instanceof Error ? error.message : String(error)}`);
    } else if (recall < 1) {
      console.log(`             want: ${q.expect.join(' | ') || '(none)'}`);
      console.log(`             got:  ${top.map((r) => r.name).join(' | ') || '(nothing)'}`);
    }
  }

  const sorted = [...latencies].sort((a, b) => a - b);
  const mean = recallTotal / QUERIES.length;

  console.log(`\n  recall@${K}   ${mean.toFixed(3)}`);
  console.log(`  p50        ${percentile(sorted, 50).toFixed(1)} ms`);
  console.log(`  p95        ${percentile(sorted, 95).toFixed(1)} ms`);
  if (failures > 0) {
    console.log(`  errors     ${failures} of ${QUERIES.length} queries threw`);
  }
  if (leaks > 0) {
    console.log(`  LEAKS      ${leaks} of ${QUERIES.length} queries returned another tenant's data`);
  }
  console.log('');
}

await main();
