import { searchText, titleCase } from './text.js';

const NEIGHBORHOOD_ALIASES: Record<string, string> = {
  silverlake: 'Silver Lake',
  'silver lake': 'Silver Lake',
  dtla: 'Downtown',
};

/** "2841 W Sunset Blvd, Silverlake, Los Angeles, CA 90026" -> "Silver Lake". */
export function neighborhoodFromAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(',').map((p) => p.trim());
  if (parts.length < 3) return null;
  const raw = parts[1]!;
  const key = searchText(raw);
  return NEIGHBORHOOD_ALIASES[key] ?? titleCase(key);
}

const CUISINE_RULES: Array<[cuisine: string, re: RegExp]> = [
  ['thai', /\b(thai|pad see ew|pad thai|pad kee mao|tom kha|som tum|khao soi|larb|isaan|boat noodle|kuay teow)\b/],
  ['italian', /\b(trattoria|pasta|tagliatelle|cacio e pepe|tonnarelli|margherita|tiramisu|burrata|negroni|ragu|vitello)\b/],
  ['french', /\b(cafe lumiere|frites|duck confit|moules|tarte tatin|oignon|sancerre|bistro)\b/],
  ['mexican', /\b(taco|tacos|birria|quesabirria|elote|horchata|carnitas|taqueria|churros|al pastor|nopales|agua de jamaica|burrito)\b/],
  ['japanese', /\b(ramen|tsukemen|gyoza|chashu|miso|shio|shoyu|tonkotsu)\b/],
  ['hawaiian', /\b(poke)\b/],
  ['chinese', /\b(dumpling|dumplings|xiao long bao|har gow|dim sum|bao|siu mai|wonton|dan dan|cheung fun|lo mai gai|scallion pancake)\b/],
  ['vietnamese', /\b(pho|banh mi|goi cuon|bun bo hue|bun cha|ca phe|che ba mau)\b/],
  ['seafood', /\b(oysters|oyster bar|branzino|chowder|shrimp louie|clam)\b/],
  ['cafe', /\b(coffee bar|coffee and|drip coffee|cortado|flat white|pour over|croissant|toast|cold brew)\b/],
  ['bakery', /\b(bagel|babka|morning bun|banana bread|croissant)\b/],
  ['deli', /\b(deli|sandwich)\b/],
  ['mediterranean', /\b(tahini|pomegranate|farro|chickpea|fennel|pistachio)\b/],
];

export function inferCuisine(restaurantName: string, dishText: string): string[] {
  const text = ` ${searchText(`${restaurantName} ${dishText}`)} `;
  return CUISINE_RULES.filter(([, re]) => re.test(text)).map(([c]) => c);
}
