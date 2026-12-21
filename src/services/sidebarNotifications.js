import { supabase } from './supabaseClient.js';
import { fetchWithTruncationCheck } from '../utils/supabasePagination.js';

export const SIDEBAR_NOTIFICATIONS_CACHE_TTL_MS = 60000;

export function createSidebarNotificationsLoader({
  runQuery = () =>
    fetchWithTruncationCheck(
      (max) =>
        supabase
          .from('erp_notifications')
          .select('id, payload, created_at')
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .limit(max),
      { limit: 40, label: 'notifications' }
    ),
  now = () => Date.now(),
  ttlMs = SIDEBAR_NOTIFICATIONS_CACHE_TTL_MS
} = {}) {
  let cachedResult = null;
  let cachedAt = 0;
  let inFlightPromise = null;

  async function fetchLatestNotifications({ force = false } = {}) {
    const currentNow = now();
    if (!force && cachedResult && currentNow - cachedAt < ttlMs) {
      return cachedResult;
    }
    if (!force && inFlightPromise) {
      return inFlightPromise;
    }

    const activePromise = Promise.resolve()
      .then(() => runQuery())
      .then((res) => {
        const result = {
          rows: Array.isArray(res?.rows) ? res.rows : [],
          warning: res?.warning || ''
        };
        cachedResult = result;
        cachedAt = now();
        return result;
      })
      .finally(() => {
        if (inFlightPromise === activePromise) {
          inFlightPromise = null;
        }
      });

    inFlightPromise = activePromise;
    return activePromise;
  }

  function clearCache() {
    cachedResult = null;
    cachedAt = 0;
    inFlightPromise = null;
  }

  return { fetchLatestNotifications, clearCache };
}

const defaultNotificationsLoader = createSidebarNotificationsLoader();

export async function fetchLatestNotifications({ force = false } = {}) {
  return defaultNotificationsLoader.fetchLatestNotifications({ force });
}

export function clearSidebarNotificationsCache() {
  defaultNotificationsLoader.clearCache();
}
