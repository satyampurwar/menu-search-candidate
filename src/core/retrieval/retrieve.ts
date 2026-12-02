import { LRUCache } from 'lru-cache';
import { getConfig } from '../config.js';
import { toVectorLiteral, type Pool, type PoolClient } from '../db/pool.js';
import { withTenant } from '../db/withTenant.js';
import type { QueryEmbedder } from '../embeddings/queryEmbedder.js';
import { describeDay, isOpenAt, isOpenDuring, type WeeklyHours } from '../menu/hours.js';
import { formatCents } from '../menu/price.js';
import { aggregateItemScores, rrf, RRF_K, type RankedList } from './fusion.js';
import { hasHardConstraints, parseQuery, type Meal, type ParsedQuery } from './queryParser.js';
import type { MatchedItem, RestaurantHit, RetrievalResult } from './types.js';

export interface RetrieveDeps {
  pool: Pool;
  /** null disables the semantic arm (lexical + structured only). */
  queryEmbedder: QueryEmbedder | null;
}

export interface RetrieveOptions {
  /** ISO 8601 instant that "open now" and meal times are evaluated against. */
  at?: string;
  limit?: number;
  signal?: AbortSignal;
}

const MEAL_WINDOWS: Record<Meal, [number, number]> = {
  breakfast: [7 * 60, 11 * 60],
  lunch: [11 * 60 + 30, 14 * 60 + 30],
  dinner: [18 * 60, 21 * 60],
  late: [22 * 60, 26 * 60],
};

interface TenantMeta {
  timezone: string;
  neighborhoods: string[];
}

const tenantMetaCache = new LRUCache<string, TenantMeta>({ max: 1000, ttl: 60_000 });

/** Call after re-ingesting so new neighbourhoods are recognised immediately. */
export function invalidateTenantMeta(): void {
  tenantMetaCache.clear();
}

async function tenantMeta(pool: Pool, tenantId: string): Promise<TenantMeta> {
  const hit = tenantMetaCache.get(tenantId);
  if (hit) return hit;
  const meta = await withTenant(pool, tenantId, async (c) => {
    const tz = await c.query<{ timezone: string }>('SELECT timezone FROM tenants WHERE id = $1', [tenantId]);
    const n = await c.query<{ neighborhood: string }>(
      'SELECT DISTINCT neighborhood FROM restaurants WHERE tenant_id = $1 AND neighborhood IS NOT NULL',
      [tenantId],
    );
    return {
      timezone: tz.rows[0]?.timezone ?? getConfig().DEFAULT_TIMEZONE,
      neighborhoods: n.rows.map((r) => r.neighborhood),
    };
  });
  tenantMetaCache.set(tenantId, meta);
  return meta;
}

/**
 * WHERE fragments plus their positional params. Restaurant-scoped queries
 * must not carry dish-level params, so the scope decides which are added.
 */
class Filters {
  readonly params: unknown[];
  readonly where: string;

  constructor(tenantId: string, p: ParsedQuery, scope: 'item' | 'restaurant') {
    this.params = [tenantId];
    const clauses = [scope === 'item' ? 'm.tenant_id = $1' : 'r.tenant_id = $1'];
    if (scope === 'item') {
      if (p.priceMaxCents != null) clauses.push(`m.price_cents <= ${this.add(p.priceMaxCents)}::int`);
      if (p.dietary.length) clauses.push(`m.dietary @> ${this.add(p.dietary)}::text[]`);
      if (p.category) clauses.push(`m.category = ${this.add(p.category)}::text`);
    }
    if (p.neighborhood) clauses.push(`r.neighborhood = ${this.add(p.neighborhood)}::text`);
    if (p.perPersonCents != null) clauses.push(`r.typical_pp_cents <= ${this.add(p.perPersonCents)}::int`);
    this.where = clauses.join(' AND ');
  }

  add(v: unknown): string {
    this.params.push(v);
    return `$${this.params.length}`;
  }
}

function tsqueryTerms(text: string): string | null {
  const terms = text
    .split(' ')
    .filter((t) => t.length >= 2 && /^[a-z0-9]+$/.test(t));
  return terms.length ? terms.join(' | ') : null;
}

interface RestaurantRow {
  id: string;
  name: string;
  address: string | null;
  neighborhood: string | null;
  cuisine: string[];
  hours_raw: string | null;
  hours: WeeklyHours | null;
  typical_pp_cents: number | null;
  min_price_cents: number | null;
  source_paths: string[];
}

interface ItemRow {
  id: string;
  restaurant_id: string;
  name: string;
  description: string;
  price_cents: number | null;
  category: string;
  dietary: string[];
  source_path: string | null;
}

async function runLists(
  c: PoolClient,
  tenantId: string,
  p: ParsedQuery,
  vector: number[] | null,
): Promise<{
  itemLists: RankedList[];
  restaurantLists: RankedList[];
  qualifying: Set<string> | null;
  /** Dish id -> restaurant id for dishes that match `p.subject` and every constraint. */
  subjectItems: Map<string, string> | null;
}> {
  const itemLists: RankedList[] = [];
  const restaurantLists: RankedList[] = [];
  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

  if (vector) {
    const f = new Filters(tenantId, p, 'item');
    const v = f.add(toVectorLiteral(vector));
    const items = await c.query<{ id: string }>(
      `SELECT m.id FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id
       WHERE ${f.where} AND m.embedding IS NOT NULL
       ORDER BY m.embedding <=> ${v}::vector LIMIT 60`,
      f.params,
    );
    itemLists.push({ name: 'semantic', weight: 1.0, ids: ids(items.rows) });

    const rf = new Filters(tenantId, p, 'restaurant');
    const rv = rf.add(toVectorLiteral(vector));
    const profiles = await c.query<{ id: string }>(
      `SELECT r.id FROM restaurants r WHERE ${rf.where} AND r.profile_embedding IS NOT NULL
       ORDER BY r.profile_embedding <=> ${rv}::vector LIMIT 15`,
      rf.params,
    );
    restaurantLists.push({ name: 'profile', weight: 0.8, ids: ids(profiles.rows) });
  }

  const terms = tsqueryTerms(p.text);
  if (terms) {
    const f = new Filters(tenantId, p, 'item');
    const t = f.add(terms);
    const lexical = await c.query<{ id: string }>(
      `SELECT m.id FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id,
              LATERAL (SELECT to_tsquery('english', ${t}::text) || to_tsquery('simple', ${t}::text) AS q) tq
       WHERE ${f.where} AND m.tsv @@ tq.q
       ORDER BY ts_rank_cd(m.tsv, tq.q, 1) DESC LIMIT 60`,
      f.params,
    );
    itemLists.push({ name: 'lexical', weight: 1.2, ids: ids(lexical.rows) });
  }

  if (p.text) {
    const f = new Filters(tenantId, p, 'item');
    const t = f.add(p.text);
    const fuzzyItems = await c.query<{ id: string }>(
      `SELECT m.id FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id
       WHERE ${f.where} AND ${t}::text <% m.name_search
       ORDER BY word_similarity(${t}::text, m.name_search) DESC LIMIT 30`,
      f.params,
    );
    itemLists.push({ name: 'fuzzy-dish', weight: 1.0, ids: ids(fuzzyItems.rows) });

    const rf = new Filters(tenantId, p, 'restaurant');
    const rt = rf.add(p.text);
    const names = await c.query<{ id: string }>(
      `SELECT r.id FROM restaurants r WHERE ${rf.where} AND ${rt}::text <% r.name_search
       ORDER BY word_similarity(${rt}::text, r.name_search) DESC LIMIT 10`,
      rf.params,
    );
    restaurantLists.push({ name: 'name', weight: 1.5, ids: ids(names.rows) });
  }

  if (p.softTags.length) {
    const f = new Filters(tenantId, p, 'item');
    const tags = f.add(p.softTags);
    const tagged = await c.query<{ id: string }>(
      `SELECT m.id FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id
       WHERE ${f.where} AND m.dietary && ${tags}::text[]
       ORDER BY cardinality(ARRAY(SELECT unnest(m.dietary) INTERSECT SELECT unnest(${tags}::text[]))) DESC, m.price_cents
       LIMIT 60`,
      f.params,
    );
    itemLists.push({ name: 'intent-tags', weight: 0.6, ids: ids(tagged.rows) });
  }

  let qualifying: Set<string> | null = null;
  let subjectItems: Map<string, string> | null = null;
  if (hasHardConstraints(p) || p.category) {
    const f = new Filters(tenantId, p, 'item');
    const structured = await c.query<{ id: string; restaurant_id: string }>(
      `SELECT m.id, m.restaurant_id FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id
       WHERE ${f.where} ORDER BY m.price_cents NULLS LAST LIMIT 200`,
      f.params,
    );
    itemLists.push({ name: 'structured', weight: 0.3, ids: ids(structured.rows) });
    qualifying = new Set(structured.rows.map((r) => r.restaurant_id));

    // The structured list admits every dish that meets the constraints, so
    // "shrimp under $25" would otherwise cite any dish under $25.
    const subjectTerms = tsqueryTerms(p.subject);
    if (subjectTerms) {
      const sf = new Filters(tenantId, p, 'item');
      const t = sf.add(subjectTerms);
      const s = sf.add(p.subject);
      const matched = await c.query<{ id: string; restaurant_id: string }>(
        `SELECT m.id, m.restaurant_id FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id
         WHERE ${sf.where}
           AND (m.tsv @@ (to_tsquery('english', ${t}::text) || to_tsquery('simple', ${t}::text))
                OR ${s}::text <% m.name_search)`,
        sf.params,
      );
      // No match means the dish is not on these menus; keep the closest options.
      if (matched.rows.length) subjectItems = new Map(matched.rows.map((r) => [r.id, r.restaurant_id]));
    }
  }

  return { itemLists, restaurantLists, qualifying, subjectItems };
}

/**
 * Hybrid retrieval for one tenant: semantic (dish + restaurant profile
 * vectors), lexical (full text), fuzzy names (trigram) and structured filters,
 * fused with reciprocal rank fusion and aggregated per restaurant.
 */
export async function retrieve(
  deps: RetrieveDeps,
  tenantId: string,
  query: string,
  opts: RetrieveOptions = {},
): Promise<RetrievalResult> {
  const started = performance.now();
  const at = opts.at ? new Date(opts.at) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error(`invalid "at" instant: ${opts.at}`);
  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 20);

  const meta = await tenantMeta(deps.pool, tenantId);
  const parsed = parseQuery(query, meta.neighborhoods);

  let vector: number[] | null = null;
  let degraded = false;
  const embedStarted = performance.now();
  const semanticText = parsed.text || (parsed.softTags.length ? parsed.original : '');
  if (deps.queryEmbedder && semanticText) {
    try {
      vector = await deps.queryEmbedder.embedQuery(semanticText, opts.signal);
    } catch {
      degraded = true;
    }
  } else if (!deps.queryEmbedder) {
    degraded = true;
  }
  const embedMs = performance.now() - embedStarted;

  const sqlStarted = performance.now();
  const { results } = await withTenant(deps.pool, tenantId, async (c) => {
    const { itemLists, restaurantLists, qualifying, subjectItems } = await runLists(c, tenantId, parsed, vector);

    const itemScores = rrf(itemLists);
    const restaurantSignals = rrf(restaurantLists);

    const itemIds = [...itemScores.keys()];
    const itemRows = itemIds.length
      ? (
          await c.query<ItemRow>(
            `SELECT m.id, m.restaurant_id, m.name, m.description, m.price_cents, m.category, m.dietary, d.path AS source_path
             FROM menu_items m LEFT JOIN source_documents d ON d.id = m.source_document_id
             WHERE m.tenant_id = $1 AND m.id = ANY($2::uuid[])`,
            [tenantId, itemIds],
          )
        ).rows
      : [];
    const itemsById = new Map(itemRows.map((r) => [r.id, r]));

    const candidateIds = new Set<string>([...restaurantSignals.keys(), ...itemRows.map((r) => r.restaurant_id)]);
    if (candidateIds.size === 0) return { results: [] as RestaurantHit[] };

    const restaurants = (
      await c.query<RestaurantRow>(
        `SELECT id, name, address, neighborhood, cuisine, hours_raw, hours, typical_pp_cents, min_price_cents, source_paths
         FROM restaurants WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
        [tenantId, [...candidateIds]],
      )
    ).rows;

    const fallbackItems = new Map<string, ItemRow[]>();
    const missing = restaurants.filter((r) => !itemRows.some((i) => i.restaurant_id === r.id)).map((r) => r.id);
    if (missing.length) {
      const rows = (
        await c.query<ItemRow>(
          `SELECT m.id, m.restaurant_id, m.name, m.description, m.price_cents, m.category, m.dietary, d.path AS source_path
           FROM menu_items m LEFT JOIN source_documents d ON d.id = m.source_document_id
           WHERE m.tenant_id = $1 AND m.restaurant_id = ANY($2::uuid[]) AND m.category = 'main'
           ORDER BY m.price_cents NULLS LAST`,
          [tenantId, missing],
        )
      ).rows;
      for (const r of rows) fallbackItems.set(r.restaurant_id, [...(fallbackItems.get(r.restaurant_id) ?? []), r]);
    }

    return {
      results: rank(
        restaurants,
        itemsById,
        itemScores,
        restaurantSignals,
        fallbackItems,
        qualifying,
        subjectItems,
        parsed,
        at,
        meta.timezone,
        limit,
      ),
    };
  });

  return {
    tenantId,
    at: at.toISOString(),
    parsed,
    results,
    degraded,
    timingsMs: {
      embed: Math.round(embedMs),
      sql: Math.round(performance.now() - sqlStarted),
      total: Math.round(performance.now() - started),
    },
  };
}

function rank(
  restaurants: RestaurantRow[],
  itemsById: Map<string, ItemRow>,
  itemScores: Map<string, { score: number; sources: Set<string> }>,
  restaurantSignals: Map<string, { score: number; sources: Set<string> }>,
  fallbackItems: Map<string, ItemRow[]>,
  qualifying: Set<string> | null,
  subjectItems: Map<string, string> | null,
  p: ParsedQuery,
  at: Date,
  timeZone: string,
  limit: number,
): RestaurantHit[] {
  const itemConstrained = p.priceMaxCents != null || p.dietary.length > 0 || p.category != null;
  const subjectRestaurants = new Set(subjectItems?.values());

  const byPrice = [...restaurants]
    .filter((r) => r.typical_pp_cents != null)
    .sort((a, b) => (p.priceLevel === 'high' ? b.typical_pp_cents! - a.typical_pp_cents! : a.typical_pp_cents! - b.typical_pp_cents!));

  const hits: RestaurantHit[] = [];
  for (const r of restaurants) {
    if (qualifying && !qualifying.has(r.id)) continue;
    const signal = restaurantSignals.get(r.id);
    // With a subject, only places serving it or named after it ("coffee" -> "Sunset Junction Coffee Bar") count.
    const servesSubject = subjectRestaurants.has(r.id);
    if (subjectItems && !servesSubject && !signal?.sources.has('name')) continue;

    const openNow = isOpenAt(r.hours, at, timeZone);
    if (p.openNow && openNow === false) continue;

    const scored = [...itemScores.entries()]
      .map(([id, s]) => ({ row: itemsById.get(id), ...s }))
      .filter((x): x is { row: ItemRow; score: number; sources: Set<string> } => x.row?.restaurant_id === r.id)
      .sort((a, b) => b.score - a.score);
    // Dishes matching the subject first; under a price, dietary or category
    // constraint they are the only ones, so every cited dish is on topic.
    if (servesSubject) {
      const onTopic = scored.filter((s) => subjectItems!.has(s.row.id));
      const rest = itemConstrained ? [] : scored.filter((s) => !subjectItems!.has(s.row.id));
      scored.splice(0, scored.length, ...onTopic, ...rest);
    }
    let score = aggregateItemScores(scored.map((s) => s.score)) + (signal?.score ?? 0);
    const matchedBy = new Set<string>([...(signal?.sources ?? []), ...scored.flatMap((s) => [...s.sources])]);

    if (p.priceLevel) {
      const idx = byPrice.findIndex((x) => x.id === r.id);
      if (idx >= 0) {
        score += 0.8 / (RRF_K + idx + 1);
        matchedBy.add(`price-${p.priceLevel}`);
      }
    }
    if (p.openNow && openNow === null) score *= 0.75;
    if (p.meal) {
      const [from, to] = MEAL_WINDOWS[p.meal];
      const open = isOpenDuring(r.hours, at, timeZone, from, to);
      if (open === false) score *= 0.6;
      else if (open === null) score *= 0.9;
    }
    if (score <= 0) continue;

    const items: MatchedItem[] = (
      scored.length
        ? scored.slice(0, 4).map((s) => ({ row: s.row, score: s.score }))
        : (fallbackItems.get(r.id) ?? []).slice(0, 3).map((row) => ({ row, score: 0 }))
    ).map(({ row, score: s }) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      priceCents: row.price_cents,
      category: row.category,
      dietary: row.dietary,
      sourcePath: row.source_path,
      score: Number(s.toFixed(4)),
    }));
    if (itemConstrained && items.length === 0) continue;

    const estimatedPartyCents = p.partySize && r.typical_pp_cents != null ? p.partySize * r.typical_pp_cents : null;
    const fitsBudget = p.perPersonCents != null && r.typical_pp_cents != null ? r.typical_pp_cents <= p.perPersonCents : null;

    hits.push({
      restaurantId: r.id,
      name: r.name,
      score: Number(score.toFixed(4)),
      address: r.address,
      neighborhood: r.neighborhood,
      cuisine: r.cuisine,
      hoursRaw: r.hours_raw,
      openNow,
      todayHours: describeDay(r.hours, at, timeZone),
      typicalPpCents: r.typical_pp_cents,
      minPriceCents: r.min_price_cents,
      estimatedPartyCents,
      fitsBudget,
      matchedBy: [...matchedBy],
      items,
      sourcePaths: r.source_paths,
      facts: [],
    });
  }

  // Every place serving the subject was filtered out (closed, say): fall back to the closest options.
  if (subjectItems && hits.length === 0) {
    return rank(restaurants, itemsById, itemScores, restaurantSignals, fallbackItems, qualifying, null, p, at, timeZone, limit);
  }

  hits.sort((a, b) => b.score - a.score);
  const top = hits.slice(0, limit);
  for (const h of top) h.facts = buildFacts(h, p);
  return top;
}

function buildFacts(h: RestaurantHit, p: ParsedQuery): string[] {
  const facts: string[] = [];
  if (h.neighborhood) facts.push(`Located in ${h.neighborhood}${h.address ? ` (${h.address})` : ''}.`);
  facts.push(
    h.openNow === null
      ? 'Opening hours are not listed on the menu.'
      : `${h.openNow ? 'Open' : 'Closed'} at the requested time; today's hours: ${h.todayHours}.`,
  );
  if (h.typicalPpCents != null) facts.push(`Typical main course: ${formatCents(h.typicalPpCents)} per person.`);
  if (h.estimatedPartyCents != null && p.partySize) {
    facts.push(`Estimated mains for ${p.partySize}: ${formatCents(h.estimatedPartyCents)} (before drinks, tax and tip).`);
  }
  if (h.fitsBudget != null && p.perPersonCents != null) {
    facts.push(
      `${h.fitsBudget ? 'Fits' : 'Exceeds'} the budget of ${formatCents(p.perPersonCents)} per person for a typical main.`,
    );
  }
  if (p.priceMaxCents != null) {
    const under = h.items.filter((i) => i.priceCents != null && i.priceCents <= p.priceMaxCents!);
    facts.push(`${under.length} listed matching dish(es) at or under ${formatCents(p.priceMaxCents)}.`);
  }
  const cheapest = [...h.items].filter((i) => i.priceCents != null).sort((a, b) => a.priceCents! - b.priceCents!)[0];
  if (cheapest) facts.push(`Cheapest matched dish: ${cheapest.name} at ${formatCents(cheapest.priceCents)}.`);
  return facts;
}
