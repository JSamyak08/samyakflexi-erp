export const SUPABASE_PAGE_SIZE = 1000;
export const SUPABASE_MAX_PAGED_ROWS = 100000;

function resolvePageError(error, onError) {
  if (typeof onError === 'function') {
    const handled = onError(error);
    if (Array.isArray(handled)) return handled;
  }
  throw error;
}

/**
 * Fetches every page from a paginated Supabase/PostgREST query in chunks of
 * `pageSize` (default 1000) until a short page is returned.
 */
export async function fetchAllPages(
  fetchPage,
  { pageSize = SUPABASE_PAGE_SIZE, maxRows = SUPABASE_MAX_PAGED_ROWS, onError = null } = {}
) {
  const size = Math.max(1, Number(pageSize) || SUPABASE_PAGE_SIZE);
  const limit = Math.max(size, Number(maxRows) || SUPABASE_MAX_PAGED_ROWS);
  const rows = [];

  for (let from = 0; from < limit; from += size) {
    const to = from + size - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) return resolvePageError(error, onError);
    const batch = Array.isArray(data) ? data : [];
    rows.push(...batch);
    if (batch.length < size) break;
  }

  return rows;
}

/**
 * Applies `.range(from, from + pageSize - 1)` repeatedly to a fresh query
 * returned by `buildQuery()`.
 */
export async function paginateQuery(buildQuery, options = {}) {
  const firstQuery = buildQuery();
  if (typeof firstQuery?.range !== 'function') {
    const { data, error } = await firstQuery;
    if (error) return resolvePageError(error, options?.onError);
    return Array.isArray(data) ? data : [];
  }
  return fetchAllPages(
    (from, to) => (from === 0 ? firstQuery : buildQuery()).range(from, to),
    options
  );
}

/**
 * Splits large `.in(...)` filter lists into URL-safe chunks.
 */
export function chunkValues(values, chunkSize = 150) {
  const size = Math.max(1, Number(chunkSize) || 150);
  const list = Array.isArray(values) ? values : [];
  const chunks = [];
  for (let i = 0; i < list.length; i += size) {
    chunks.push(list.slice(i, i + size));
  }
  return chunks;
}
