/**
 * Classification of "search by meaning" results using the backend's
 * relaxation metadata.
 *
 * The server labels every result it returns for a relaxation-aware
 * search: `relaxed` lists the non-safety preferences that recipe
 * misses (time, cuisine, a named main ingredient) and `kept` lists
 * what it still satisfies. A result with a non-empty `relaxed` list
 * is an alternative, never an exact match — the Recipes page used to
 * ignore this metadata and show relaxed results under "Exact
 * matches". Classification must come from this metadata, not from
 * re-checking the recipe in the browser: the backend knows which
 * preferences the search words actually asked for.
 */

export interface RelaxedConstraintMeta {
  /** Canonical key, e.g. 'time', 'cuisine', 'main-ingredient'. */
  key: string;
  /** Plain-English label, e.g. "Takes 35 minutes, over your 20-minute limit". */
  label: string;
  /** How far past the preference it sits (1 = just past it). */
  degree?: number;
}

export interface RelaxationMeta {
  relaxed?: RelaxedConstraintMeta[];
  kept?: string[];
}

/** True when the backend relaxed at least one preference for this result. */
export function isRelaxedResult(item: RelaxationMeta): boolean {
  return Array.isArray(item.relaxed) && item.relaxed.length > 0;
}

export interface ClassifiedSearchResults<T> {
  /** Results that miss nothing the search asked for. */
  exact: T[];
  /** Results offered only because a preference was relaxed. */
  alternatives: T[];
}

/**
 * Split meaning-search results into exact matches and alternatives,
 * preserving the backend's ranking within each group. Results with
 * no relaxation metadata (an older server, or a plain search that
 * never asked about relaxation) count as exact, matching the plain
 * search payload where nothing was relaxed.
 */
export function classifySearchResults<T extends RelaxationMeta>(
  items: T[]
): ClassifiedSearchResults<T> {
  const exact: T[] = [];
  const alternatives: T[] = [];
  for (const item of items) {
    (isRelaxedResult(item) ? alternatives : exact).push(item);
  }
  return { exact, alternatives };
}
