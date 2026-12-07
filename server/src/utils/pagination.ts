/**
 * Shared limit/offset pagination parsing.
 *
 * Defaults preserve each endpoint's historical page size (admin lists
 * 100, grocery/meal-plan lists 20) so existing callers see the same
 * first page; `offset` (or the older `page`) reaches the rest instead
 * of the list silently truncating at the cap. Invalid values fall back
 * to the defaults rather than erroring, matching the previous
 * grocery/meal-plan list behaviour.
 */
export interface Pagination {
  limit: number;
  offset: number;
}

export interface PagedResult<T> extends Pagination {
  items: T[];
  total: number;
}

function toInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined;
  }
  return undefined;
}

/** Clamp a caller-supplied limit/offset pair to sane bounds. */
export function normalizePagination(
  input: { limit?: unknown; offset?: unknown } | undefined,
  defaultLimit: number,
  maxLimit = 500
): Pagination {
  const rawLimit = toInt(input?.limit);
  const rawOffset = toInt(input?.offset);
  return {
    limit: rawLimit !== undefined && rawLimit > 0 ? Math.min(maxLimit, rawLimit) : defaultLimit,
    offset: rawOffset !== undefined && rawOffset > 0 ? rawOffset : 0,
  };
}

/**
 * Parse `?limit=&offset=` (preferred) or the legacy `?page=&limit=`
 * from a query object. An explicit offset wins over page.
 */
export function parsePagination(
  query: Record<string, unknown> | undefined,
  defaultLimit: number,
  maxLimit = 500
): Pagination & { page: number } {
  const { limit, offset: rawOffset } = normalizePagination(
    { limit: query?.limit, offset: query?.offset },
    defaultLimit,
    maxLimit
  );
  let offset = rawOffset;
  if (query?.offset === undefined && query?.page !== undefined) {
    const page = toInt(query.page);
    if (page !== undefined && page > 1) offset = (page - 1) * limit;
  }
  return { limit, offset, page: Math.floor(offset / limit) + 1 };
}
