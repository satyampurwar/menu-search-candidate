import type { RawItem, RawRestaurant } from '../types.js';

const ADDRESS_LINE = /\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/;
const HOURS_LINE = /^hours?\s*:/i;
const PAGE_MARKER = /^--\s*\d+\s+of\s+\d+\s*--$/;
/** "Cacio e Pepe .... 18", "Steak Frites  32 + tax", "Pad See Ew .... 13.00 USD". */
const ITEM_LINE =
  /^(.+?)\s*(?:\.{2,}|…+|\t+|\s{2,})\s*(\$?\s*\d{1,4}(?:[.,]\d{1,2})?(?:\s*USD)?(?:\s*\+\s*tax)?)\s*$/i;

/**
 * Parses a single-restaurant menu laid out as:
 *   Name / address / "Hours: ..." / then "Dish .... price" lines, each
 *   followed by zero or more description lines.
 */
export function parseMenuText(text: string): RawRestaurant | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\u00a0/g, ' ').trimEnd())
    .map((l) => l.trim().length === 0 ? '' : l.trim())
    .filter((l) => l.length > 0 && !PAGE_MARKER.test(l));
  if (lines.length === 0) return null;

  const restaurant: RawRestaurant = { name: lines[0]!, address: null, hoursRaw: null, items: [] };
  let current: RawItem | null = null;

  for (const line of lines.slice(1)) {
    if (!restaurant.address && !current && ADDRESS_LINE.test(line)) {
      restaurant.address = line;
      continue;
    }
    if (!restaurant.hoursRaw && HOURS_LINE.test(line)) {
      restaurant.hoursRaw = line.replace(HOURS_LINE, '').trim();
      continue;
    }
    const m = ITEM_LINE.exec(line);
    if (m) {
      current = { name: m[1]!.trim(), description: '', priceRaw: m[2]!.trim() };
      restaurant.items.push(current);
      continue;
    }
    if (current) {
      current.description = current.description ? `${current.description} ${line}` : line;
    }
  }
  return restaurant.items.length > 0 ? restaurant : null;
}
