/** "$4.50", "18", "14.00 USD", "32 + tax" -> cents. Returns null when no amount is present. */
export function parsePriceCents(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const m = /(\d{1,4}(?:[.,]\d{1,2})?)/.exec(raw.replace(/\s+/g, ' '));
  if (!m?.[1]) return null;
  const value = Number(m[1].replace(',', '.'));
  return Number.isFinite(value) ? Math.round(value * 100) : null;
}

export function formatCents(cents: number | null | undefined): string {
  if (cents == null) return 'price n/a';
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}
