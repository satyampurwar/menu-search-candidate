import { parse } from 'csv-parse/sync';
import type { RawRestaurant } from '../types.js';

const COLUMNS = ['restaurant', 'address', 'hours', 'dish', 'price', 'description'] as const;

const ADDRESS_END = /\b[A-Z]{2}\s+\d{5}(?:-\d{4})?$/;
const HOURS_FIELD =
  /^(?:(?:mon|tue|wed|thu|fri|sat|sun)\w*\b|daily\b|closed\b|\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*(?:-|–|to)\s*\d)/i;
const PRICE_FIELD = /^\$?\s*\d{1,4}(?:\.\d{1,2})?\s*(?:usd)?(?:\s*\+\s*tax)?$/i;

/**
 * Rebuilds a row whose unquoted commas split fields apart, e.g.
 * `Ramen House,2932 W Sunset Blvd, Silver Lake, Los Angeles, CA 90026,12:00-15:00, 17:30-23:00,Shoyu Ramen, classic,15,Soy tare, chicken`.
 * Anchors: the address ends with "ST 12345", hours look like times, the price
 * is the first bare number after the dish.
 */
export function repairRow(fields: string[]): string[] | null {
  const f = fields.map((s) => s.trim());
  const restaurant = f[0];
  if (!restaurant) return null;

  let i = 1;
  const address: string[] = [];
  while (i < f.length) {
    address.push(f[i]!);
    i += 1;
    if (ADDRESS_END.test(f[i - 1]!)) break;
  }
  if (!ADDRESS_END.test(address.at(-1) ?? '')) return null;

  const hours: string[] = [];
  while (i < f.length && HOURS_FIELD.test(f[i]!)) {
    hours.push(f[i]!);
    i += 1;
  }

  const priceIdx = f.findIndex((v, idx) => idx > i && PRICE_FIELD.test(v));
  if (priceIdx < 0) return null;

  return [
    restaurant,
    address.join(', '),
    hours.join(', '),
    f.slice(i, priceIdx).join(', '),
    f[priceIdx]!,
    f.slice(priceIdx + 1).join(', '),
  ];
}

/**
 * Parses menu exports with columns restaurant,address,hours,dish,price,description.
 * Tolerates tool preambles/footers and rows broken by unquoted commas.
 */
export function parseMenuCsv(text: string): RawRestaurant[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const headerIdx = lines.findIndex((l) => /^\s*restaurant\s*,\s*address\s*,/i.test(l));
  if (headerIdx < 0) throw new Error('no restaurant,address,... header row found');

  const byName = new Map<string, RawRestaurant>();
  for (const line of lines.slice(headerIdx + 1)) {
    if (!line.trim() || line.trim().startsWith('--')) continue;
    let fields: string[];
    try {
      fields = (parse(line, { relax_quotes: true, relax_column_count: true, trim: true }) as string[][])[0] ?? [];
    } catch {
      continue;
    }
    let row: string[] | null = fields;
    if (fields.length !== COLUMNS.length) row = repairRow(fields);
    if (!row) continue;

    const [restaurant, address, hours, dish, price, description] = row as [string, string, string, string, string, string];
    if (!restaurant || !dish) continue;

    let r = byName.get(restaurant);
    if (!r) {
      r = { name: restaurant, address: address || null, hoursRaw: hours || null, items: [] };
      byName.set(restaurant, r);
    }
    r.address ??= address || null;
    r.hoursRaw ??= hours || null;
    r.items.push({ name: dish, description: description ?? '', priceRaw: price || null });
  }
  return [...byName.values()];
}
