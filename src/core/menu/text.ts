/** Lowercase, strip accents and punctuation, collapse spaces: "Bella Nonna's" -> "bella nonnas". */
export function searchText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Identity key for deduplication: "Bella Nonna's Trattoria" and "Bella Nonnas Trattoria" collide. */
export function normKey(s: string): string {
  return searchText(s).replace(/ /g, '');
}

/**
 * Repairs UTF-8 that was decoded as Latin-1 somewhere upstream
 * ("CafÃ© LumiÃ¨re" -> "Café Lumière"), one byte sequence at a time so that
 * correctly encoded characters elsewhere in the text are left alone.
 */
export function fixMojibake(s: string): string {
  return s.replace(/[\u00c2-\u00f4][\u0080-\u00bf]{1,3}/g, (m) => {
    const decoded = Buffer.from(m, 'latin1').toString('utf8');
    return decoded.includes('\uFFFD') || decoded.length !== 1 ? m : decoded;
  });
}

export function titleCase(s: string): string {
  return s.replace(/\b([a-z])/g, (m) => m.toUpperCase());
}
