import type { Result, SearchOptions } from './types.js';

/**
 * Rank restaurants for one end user's query, within one tenant.
 *
 * This is the function the eval harness calls. Everything else in the repo
 * is yours to restructure.
 */
export async function search(
  tenantId: string,
  userId: string,
  query: string,
  options: SearchOptions = {},
): Promise<Result[]> {
  // TODO: this is yours.
  void tenantId;
  void userId;
  void query;
  void options;
  return [];
}
