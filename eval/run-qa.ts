/**
 * Checks the structured half of retrieval: budgets, price caps, categories,
 * dietary tags, open-now and neighbourhood filters. Every returned dish and
 * restaurant must satisfy the parsed constraints, so the LLM is only ever
 * handed facts that already answer the question correctly.
 *
 *   npm run eval:qa
 */
import { readFileSync } from 'node:fs';
import { closePools, getAppPool } from '../src/core/db/pool.js';
import { OpenRouterEmbedder } from '../src/core/embeddings/openrouterEmbedder.js';
import { QueryEmbedder } from '../src/core/embeddings/queryEmbedder.js';
import type { ParsedQuery } from '../src/core/retrieval/queryParser.js';
import { retrieve } from '../src/core/retrieval/retrieve.js';

interface QaCase {
  id: string;
  tenantId: string;
  query: string;
  at?: string;
  parsed?: Partial<ParsedQuery>;
  include?: string[];
  exclude?: string[];
}

const AT = '2026-03-12T19:30:00-07:00';
const cases = readFileSync(new URL('./qa.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as QaCase);

const pool = getAppPool();
const deps = { pool, queryEmbedder: new QueryEmbedder(new OpenRouterEmbedder(), pool) };
let failed = 0;

for (const c of cases) {
  const res = await retrieve(deps, c.tenantId, c.query, { at: c.at ?? AT, limit: 5 });
  const p = res.parsed;
  const problems: string[] = [];

  for (const [key, want] of Object.entries(c.parsed ?? {})) {
    const got = p[key as keyof ParsedQuery];
    if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`parsed.${key}=${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
  if (res.results.length === 0) problems.push('no results');

  const names = res.results.map((r) => r.name);
  for (const n of c.include ?? []) if (!names.slice(0, 3).includes(n)) problems.push(`"${n}" not in top 3`);
  for (const n of c.exclude ?? []) if (names.includes(n)) problems.push(`"${n}" should be excluded`);

  for (const r of res.results) {
    if (p.perPersonCents != null && (r.typicalPpCents == null || r.typicalPpCents > p.perPersonCents)) {
      problems.push(`${r.name} typical ${r.typicalPpCents} > budget ${p.perPersonCents}`);
    }
    if (p.openNow && r.openNow === false) problems.push(`${r.name} is closed`);
    if (p.neighborhood && r.neighborhood !== p.neighborhood) problems.push(`${r.name} is in ${r.neighborhood}`);
    if (p.dietary.length && !r.items.some((i) => p.dietary.every((t) => i.dietary.includes(t)))) {
      problems.push(`${r.name} has no ${p.dietary.join('+')} dish`);
    }
    for (const i of r.items) {
      if (p.priceMaxCents != null && (i.priceCents == null || i.priceCents > p.priceMaxCents)) {
        problems.push(`${r.name}: ${i.name} costs ${i.priceCents}`);
      }
      if (p.category && i.category !== p.category) problems.push(`${r.name}: ${i.name} is ${i.category}, not ${p.category}`);
    }
  }

  if (problems.length) failed += 1;
  console.log(`${problems.length ? 'FAIL' : 'ok  '}  ${c.id}  ${c.tenantId.padEnd(12)}  ${c.query.padEnd(40)}  ${names.slice(0, 3).join(' | ')}`);
  for (const pr of problems) console.log(`        - ${pr}`);
}

console.log(`\n${cases.length - failed}/${cases.length} QA checks passed`);
await closePools();
process.exit(failed ? 1 : 0);
