/** Rank constant for reciprocal rank fusion. Smaller than the usual 60 because candidate lists are short. */
export const RRF_K = 10;

export interface RankedList {
  name: string;
  weight: number;
  /** Ids in rank order, best first. */
  ids: string[];
}

/** Weighted reciprocal rank fusion: score(id) = sum of weight / (K + rank). */
export function rrf(lists: RankedList[], k = RRF_K): Map<string, { score: number; sources: Set<string> }> {
  const out = new Map<string, { score: number; sources: Set<string> }>();
  for (const list of lists) {
    list.ids.forEach((id, idx) => {
      const entry = out.get(id) ?? { score: 0, sources: new Set<string>() };
      entry.score += list.weight / (k + idx + 1);
      entry.sources.add(list.name);
      out.set(id, entry);
    });
  }
  return out;
}

/**
 * Restaurant score from its dish scores: the best dish dominates, the next
 * two add depth, so a place with three vegan dishes beats one with a single
 * vegan dish of similar quality.
 */
export function aggregateItemScores(scores: number[]): number {
  const s = [...scores].sort((a, b) => b - a);
  return (s[0] ?? 0) + 0.5 * (s[1] ?? 0) + 0.25 * (s[2] ?? 0);
}
