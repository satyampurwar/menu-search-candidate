import type { ParsedQuery } from './queryParser.js';

export interface MatchedItem {
  id: string;
  name: string;
  description: string;
  priceCents: number | null;
  category: string;
  dietary: string[];
  sourcePath: string | null;
  score: number;
}

export interface RestaurantHit {
  restaurantId: string;
  name: string;
  score: number;
  address: string | null;
  neighborhood: string | null;
  cuisine: string[];
  hoursRaw: string | null;
  /** null when the menu lists no hours. */
  openNow: boolean | null;
  todayHours: string;
  typicalPpCents: number | null;
  minPriceCents: number | null;
  estimatedPartyCents: number | null;
  /** null when the user gave no per-person budget. */
  fitsBudget: boolean | null;
  matchedBy: string[];
  items: MatchedItem[];
  sourcePaths: string[];
  /** Deterministic statements handed to the LLM verbatim. */
  facts: string[];
}

export interface RetrievalResult {
  tenantId: string;
  at: string;
  parsed: ParsedQuery;
  results: RestaurantHit[];
  /** True when the semantic arm was skipped (embedding call failed or timed out). */
  degraded: boolean;
  timingsMs: { embed: number; sql: number; total: number };
}
