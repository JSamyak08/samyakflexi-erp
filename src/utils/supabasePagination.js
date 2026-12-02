export const SUPABASE_PAGE_SIZE = 1000;
export const SUPABASE_MAX_PAGED_ROWS = 100000;
export const TRUNCATION_INCOMPLETE_MESSAGE = 'More rows exist, results incomplete';

export function buildTruncationError(label, count, limit) {
  const target = label ? `${label}` : 'query';
  return new Error(
    `${TRUNCATION_INCOMPLETE_MESSAGE}: ${target} returned ${Number(count).toLocaleString('en-US')} rows and hit the ${Number(limit).toLocaleString('en-US')}-row limit.`
  );
}

/**
 * Throws loudly if a capped/unpaged query returned at or above its row limit so
 * silent truncation cannot happen anywhere.
 */
export function throwIfRowsTruncated(rows, limit, label = 'query') {
  const list = Array.isArray(rows) ? rows : [];
  const cap = Number(limit);
  if (Number.isFinite(cap) && cap > 0 && list.length >= cap) {
    throw buildTruncationError(label, list.length, cap);
  }
  return list;
}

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
 * Never truncates silently if `maxRows` is exceeded or a server limit cuts a page.
 */
export async function fetchAllPages(
  fetchPage,
  { pageSize = SUPABASE_PAGE_SIZE, maxRows = SUPABASE_MAX_PAGED_ROWS, label = 'paginated query', onError = null } = {}
) {
  const size = Math.max(1, Number(pageSize) || SUPABASE_PAGE_SIZE);
  const limit = Math.max(size, Number(maxRows) || SUPABASE_MAX_PAGED_ROWS);
  const rows = [];

  for (let from = 0; ; from += size) {
    if (from >= limit) {
      const { data, error } = await fetchPage(from, from);
      if (error) return resolvePageError(error, onError);
      const overflow = Array.isArray(data) ? data : [];
      if (overflow.length > 0) {
        throw new Error(
          `${TRUNCATION_INCOMPLETE_MESSAGE}: ${label} exceeded the ${limit.toLocaleString('en-US')}-row limit.`
        );
      }
      break;
    }
    const to = Math.min(from + size - 1, limit - 1);
    const expectedSize = to - from + 1;
    const { data, error, count } = await fetchPage(from, to);
    if (error) return resolvePageError(error, onError);
    const batch = Array.isArray(data) ? data : [];
    rows.push(...batch);
    if (batch.length < expectedSize) {
      if (typeof count === 'number' && count > rows.length) {
        throw new Error(
          `${TRUNCATION_INCOMPLETE_MESSAGE}: ${label} received ${rows.length.toLocaleString('en-US')} of ${count.toLocaleString('en-US')} server rows (server page cap reached).`
        );
      }
      break;
    }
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
 * Runs a capped `.limit(limit + 1)` query for bounded UI lists and reports
 * explicitly whether more rows exist on the server instead of truncating silently.
 */
export async function fetchWithTruncationCheck(
  buildLimitedQuery,
  { limit = 40, label = 'records', throwOnTruncated = false } = {}
) {
  const safeLimit = Math.max(1, Number(limit) || 40);
  const { data, error } = await buildLimitedQuery(safeLimit + 1);
  if (error) throw error;
  const all = Array.isArray(data) ? data : [];
  const truncated = all.length > safeLimit;
  const rows = truncated ? all.slice(0, safeLimit) : all;
  if (truncated && throwOnTruncated) {
    throw buildTruncationError(label, all.length, safeLimit);
  }
  return {
    rows,
    truncated,
    warning: truncated
      ? `${TRUNCATION_INCOMPLETE_MESSAGE}: showing first ${safeLimit} ${label}.`
      : ''
  };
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
