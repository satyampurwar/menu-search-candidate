/**
 * Prints the full retrieval result (parsed constraints, ranked restaurants,
 * matched dishes, computed facts) for one query. No LLM call.
 *
 *   npm run query -- loc_lumen "dinner for 2 under $30 per person"
 *   npm run query -- loc_lumen "tacos under $5" --at=2026-03-12T19:30:00-07:00 --json
 */
import { closePools, getAppPool } from '../src/core/db/pool.js';
import { OpenRouterEmbedder } from '../src/core/embeddings/openrouterEmbedder.js';
import { QueryEmbedder } from '../src/core/embeddings/queryEmbedder.js';
import { formatCents } from '../src/core/menu/price.js';
import { retrieve } from '../src/core/retrieval/retrieve.js';

const args = process.argv.slice(2);
const flags = new Map(
  args.filter((a) => a.startsWith('--')).map((a) => {
    const [k, v] = a.slice(2).split('=');
    return [k!, v ?? 'true'] as const;
  }),
);
const [tenantId, ...words] = args.filter((a) => !a.startsWith('--'));
if (!tenantId || words.length === 0) {
  console.error('usage: npm run query -- <tenantId> "<query>" [--at=ISO] [--limit=N] [--json]');
  process.exit(1);
}

const pool = getAppPool();
const result = await retrieve(
  { pool, queryEmbedder: new QueryEmbedder(new OpenRouterEmbedder(), pool) },
  tenantId,
  words.join(' '),
  { at: flags.get('at') ?? '2026-03-12T19:30:00-07:00', limit: Number(flags.get('limit') ?? 5) },
);

if (flags.has('json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const p = result.parsed;
  console.log(`\nquery    ${p.original}`);
  console.log(
    `parsed   text="${p.text}" priceMax=${p.priceMaxCents ?? '-'} perPerson=${p.perPersonCents ?? '-'} ` +
      `party=${p.partySize ?? '-'} level=${p.priceLevel ?? '-'} openNow=${p.openNow} meal=${p.meal ?? '-'} ` +
      `dietary=[${p.dietary}] soft=[${p.softTags}] area=${p.neighborhood ?? '-'}`,
  );
  console.log(`timings  ${JSON.stringify(result.timingsMs)}${result.degraded ? '  (degraded: no semantic arm)' : ''}\n`);
  result.results.forEach((r, i) => {
    console.log(`${i + 1}. ${r.name}  score=${r.score}  [${r.matchedBy.join(', ')}]`);
    for (const it of r.items) console.log(`     - ${it.name} ${formatCents(it.priceCents)}  ${it.description}`);
    for (const f of r.facts) console.log(`     * ${f}`);
  });
  console.log('');
}
await closePools();
