import { createHash } from 'node:crypto';
import { parseHours, type WeeklyHours } from '../menu/hours.js';
import { inferCuisine, neighborhoodFromAddress } from '../menu/places.js';
import { formatCents, median, parsePriceCents } from '../menu/price.js';
import { categorize, dietaryTags, type Category } from '../menu/tags.js';
import { normKey, searchText } from '../menu/text.js';
import type { ParsedDocument } from './types.js';

export interface BuiltItem {
  name: string;
  nameSearch: string;
  description: string;
  priceCents: number | null;
  priceRaw: string | null;
  category: Category;
  dietary: string[];
  sourcePath: string;
  chunkText: string;
  chunkSha: string;
}

export interface BuiltRestaurant {
  name: string;
  nameNorm: string;
  nameSearch: string;
  address: string | null;
  neighborhood: string | null;
  hoursRaw: string | null;
  hours: WeeklyHours | null;
  cuisine: string[];
  typicalPpCents: number | null;
  minPriceCents: number | null;
  maxPriceCents: number | null;
  sourcePaths: string[];
  profileText: string;
  profileSha: string;
  items: BuiltItem[];
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

interface Draft {
  name: string;
  address: string | null;
  hoursRaw: string | null;
  /** Higher wins when two documents disagree on name/address/hours. */
  rank: number;
  sourcePaths: string[];
  items: Map<string, { name: string; description: string; priceRaw: string | null; sourcePath: string; rank: number }>;
}

/**
 * Merges every parsed document of one tenant into deduplicated restaurants.
 * A dedicated single-restaurant menu outranks a multi-restaurant export, so
 * "Bella Nonna's Trattoria" (PDF, full hours) wins over the CSV spelling.
 */
export function buildTenantRestaurants(docs: ParsedDocument[]): BuiltRestaurant[] {
  const drafts = new Map<string, Draft>();

  for (const doc of docs) {
    const docRank = (doc.dedicated ? 2 : 1) + (doc.format === 'csv' ? 0 : 1);
    for (const r of doc.restaurants) {
      const key = normKey(r.name);
      let d = drafts.get(key);
      if (!d) {
        d = { name: r.name, address: r.address, hoursRaw: r.hoursRaw, rank: docRank, sourcePaths: [], items: new Map() };
        drafts.set(key, d);
      } else if (docRank > d.rank) {
        d.name = r.name;
        d.address = r.address ?? d.address;
        d.hoursRaw = r.hoursRaw ?? d.hoursRaw;
        d.rank = docRank;
      } else {
        d.address ??= r.address;
        d.hoursRaw ??= r.hoursRaw;
      }
      if (!d.sourcePaths.includes(doc.path)) d.sourcePaths.push(doc.path);

      for (const item of r.items) {
        const ik = normKey(item.name);
        const prev = d.items.get(ik);
        const richer = !prev || docRank > prev.rank || (docRank === prev.rank && item.description.length > prev.description.length);
        if (richer) d.items.set(ik, { ...item, sourcePath: doc.path, rank: docRank });
      }
    }
  }

  return [...drafts.values()].map(finalize).sort((a, b) => a.name.localeCompare(b.name));
}

function finalize(d: Draft): BuiltRestaurant {
  const neighborhood = neighborhoodFromAddress(d.address);
  const rawItems = [...d.items.values()];
  const cuisine = inferCuisine(d.name, rawItems.map((i) => `${i.name} ${i.description}`).join(' '));

  const items = rawItems.map((i) => {
    const priceCents = parsePriceCents(i.priceRaw);
    const category = categorize(i.name, i.description);
    const dietary = dietaryTags(i.name, i.description);
    const chunkText = [
      `${i.name}${i.description ? `: ${i.description}` : ''}.`,
      dietary.length ? `Tags: ${dietary.join(', ')}.` : '',
      `${category} at ${d.name}${cuisine.length ? ` (${cuisine.join(', ')})` : ''}${neighborhood ? `, ${neighborhood}` : ''}.`,
      priceCents != null ? `Price ${formatCents(priceCents)}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return {
      name: i.name,
      nameSearch: searchText(i.name),
      description: i.description,
      priceCents,
      priceRaw: i.priceRaw,
      category,
      dietary,
      sourcePath: i.sourcePath,
      chunkText,
      chunkSha: sha(chunkText),
    } satisfies BuiltItem;
  });

  const prices = items.map((i) => i.priceCents).filter((p): p is number => p != null);
  const mains = items.filter((i) => i.category === 'main' && i.priceCents != null).map((i) => i.priceCents!);
  const typicalPpCents = median(mains.length ? mains : prices);

  const tagCounts = new Map<string, number>();
  for (const i of items) for (const t of i.dietary) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
  const notable = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);

  const profileText = [
    `${d.name}.`,
    cuisine.length ? `${cuisine.join(', ')} restaurant` : 'Restaurant',
    neighborhood ? `in ${neighborhood}.` : '.',
    d.hoursRaw ? `Hours: ${d.hoursRaw}.` : 'Hours not listed.',
    typicalPpCents != null ? `Typical main ${formatCents(typicalPpCents)} per person.` : '',
    notable.length ? `Menu notes: ${notable.join(', ')}.` : '',
    `Menu: ${items.map((i) => (i.description ? `${i.name} (${i.description})` : i.name)).join('; ')}.`,
  ]
    .filter(Boolean)
    .join(' ');

  return {
    name: d.name,
    nameNorm: normKey(d.name),
    nameSearch: searchText(d.name),
    address: d.address,
    neighborhood,
    hoursRaw: d.hoursRaw,
    hours: parseHours(d.hoursRaw),
    cuisine,
    typicalPpCents,
    minPriceCents: prices.length ? Math.min(...prices) : null,
    maxPriceCents: prices.length ? Math.max(...prices) : null,
    sourcePaths: d.sourcePaths,
    profileText,
    profileSha: sha(profileText),
    items,
  };
}
