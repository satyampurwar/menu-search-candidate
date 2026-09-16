/** One ranked restaurant, as returned to an end user. */
export interface Result {
  restaurantId: string;
  name: string;
  /** Higher is better. The scale is yours to define. */
  score: number;
  /** Optional: whatever you want to show as the reason this matched. */
  matched?: string[];
}

export interface SearchOptions {
  /**
   * Instant to evaluate the query against, as an ISO 8601 string.
   * The eval harness always sets this so runs are reproducible.
   */
  at?: string;
  limit?: number;
}
