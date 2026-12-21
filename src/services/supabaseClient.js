import { createClient } from '@supabase/supabase-js';

// Helper to set cookie for extra persistence against cache wipes
const setCookie = (name, value, days = 365) => {
  try {
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    document.cookie = `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Strict`;
  } catch (e) {
    // Ignore cookie errors in restricted environments
  }
};

const getCookie = (name) => {
  try {
    return document.cookie.split('; ').reduce((r, v) => {
      const parts = v.split('=');
      return parts[0] === name ? decodeURIComponent(parts[1]) : r;
    }, '');
  } catch (e) {
    return '';
  }
};

const removeCookie = (name) => {
  try {
    document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  } catch (e) {}
};

/**
 * Credential retrieval (LocalStorage -> SessionStorage -> Cookie -> Env).
 * There is no production project fallback. A missing URL or anon key leaves
 * the client unconfigured.
 */
export const getSupabaseCredentials = () => {
  let url = '';
  let key = '';

  const cleanVal = (val) => {
    if (!val) return '';
    const s = String(val).trim();
    if (
      s === 'null' || 
      s === 'undefined' || 
      s === '[object Object]' || 
      s === 'placeholder' ||
      s.includes('your-supabase-project') ||
      s.includes('your-supabase-anon-key')
    ) {
      return '';
    }
    return s;
  };

  try { url = cleanVal(localStorage.getItem('samyak_supabase_url')); } catch (e) {}
  if (!url) try { url = cleanVal(sessionStorage.getItem('samyak_supabase_url')); } catch (e) {}
  if (!url) url = cleanVal(getCookie('samyak_supabase_url'));
  if (!url) url = cleanVal(import.meta.env.VITE_SUPABASE_URL || '');

  try { key = cleanVal(localStorage.getItem('samyak_supabase_key')); } catch (e) {}
  if (!key) try { key = cleanVal(sessionStorage.getItem('samyak_supabase_key')); } catch (e) {}
  if (!key) key = cleanVal(getCookie('samyak_supabase_key'));
  if (!key) key = cleanVal(import.meta.env.VITE_SUPABASE_ANON_KEY || '');

  return { url, key };
};

/**
 * Check if valid non-placeholder credentials are present
 */
export const isSupabaseConfigured = () => {
  const { url, key } = getSupabaseCredentials();
  return Boolean(
    url && 
    key && 
    url.startsWith('http') &&
    !url.includes('your-supabase-project') && 
    !key.includes('your-supabase-anon-key')
  );
};

// Internal active client cache
let currentClientInstance = null;
let currentClientKey = '';

export const hasSupabaseClient = () => Boolean(currentClientInstance);

/**
 * Returns the live active Supabase client, re-instantiating automatically
 * if credentials have changed or were newly provided.
 */
export const getSupabaseClient = () => {
  const { url, key } = getSupabaseCredentials();
  const credentialHash = `${url}::${key}`;

  if (!currentClientInstance || currentClientKey !== credentialHash) {
    const validUrl = url && url.startsWith('http') ? url : 'https://placeholder.supabase.co';
    const validKey = key || 'placeholder-key';

    currentClientInstance = createClient(validUrl, validKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      },
      db: {
        schema: 'public'
      },
      global: {
        headers: { 'x-application-name': 'SamyakFlexiERP' }
      }
    });
    currentClientKey = credentialHash;
  }

  return currentClientInstance;
};

/**
 * Dynamic Proxy for `supabase` export.
 * Guarantees that calls to `supabase.from(...)` or `supabase.auth` ALWAYS use
 * the latest configured client instance even if credentials were updated at runtime.
 */
export const supabase = new Proxy({}, {
  get(_target, prop) {
    const client = getSupabaseClient();
    if (prop === 'constructor' || typeof prop === 'symbol') {
      return Reflect.get(client, prop);
    }
    const value = client[prop];
    return typeof value === 'function' ? value.bind(client) : value;
  },
  has(_target, prop) {
    return prop in getSupabaseClient();
  },
  getPrototypeOf() {
    return Object.getPrototypeOf(getSupabaseClient());
  }
});

/**
 * Race a promise against a timeout. The underlying request is not aborted;
 * callers use this so a hung probe cannot block the dashboard loader.
 */
export function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const guarded = Promise.resolve(promise);
  // Promise.race settles on the first result. A later rejection of the loser
  // must already have a handler or the printing page reports it as uncaught.
  guarded.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([guarded, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Anonymous clients cannot read public tables after the RBAC lockdown.
 * A table probe is only valid once a user access token is present.
 */
export function sessionCanReadTables(session) {
  return Boolean(session && typeof session.access_token === 'string' && session.access_token);
}

let sessionStorageProbeDone = false;
let cachedStorageOnline = false;
let cachedStorageBucket = null;
let sessionStorageProbeInFlight = null;

export function resetSessionStorageProbeCache() {
  sessionStorageProbeDone = false;
  cachedStorageOnline = false;
  cachedStorageBucket = null;
  sessionStorageProbeInFlight = null;
}

/**
 * Probes Supabase Cloud Storage buckets at most once per page session
 * and reuses the remembered status on subsequent health checks.
 */
export async function probeStorageStatusOnce(client, timeoutFn = withTimeout) {
  if (sessionStorageProbeDone) {
    return {
      storageOnline: cachedStorageOnline,
      storageBucket: cachedStorageBucket
    };
  }
  if (sessionStorageProbeInFlight) {
    return sessionStorageProbeInFlight;
  }

  const probePromise = (async () => {
    let storageOnline = false;
    let storageBucket = null;

    try {
      const { data: buckets, error: storageError } = await timeoutFn(
        client.storage.listBuckets(),
        2000,
        'storage health check'
      );
      if (!storageError && Array.isArray(buckets)) {
        const erpBucket = buckets.find(b => b.name === 'erp-files' || b.name === 'artwork' || b.name === 'artworks');
        if (erpBucket) {
          storageOnline = true;
          storageBucket = erpBucket.name;
        } else {
          storageOnline = buckets.length > 0;
          storageBucket = buckets[0]?.name || 'default';
        }
      } else {
        // Direct probe on 'erp-files' or 'artwork'
        const { data: files } = await timeoutFn(
          client.storage.from('erp-files').list('', { limit: 1 }),
          2000,
          'storage bucket probe'
        );
        if (files) {
          storageOnline = true;
          storageBucket = 'erp-files';
        }
      }
    } catch (sErr) {
      console.warn('[Supabase Client] Storage check notice:', sErr);
    } finally {
      sessionStorageProbeDone = true;
      cachedStorageOnline = storageOnline;
      cachedStorageBucket = storageBucket;
      sessionStorageProbeInFlight = null;
    }

    return { storageOnline, storageBucket };
  })();

  sessionStorageProbeInFlight = probePromise;
  return probePromise;
}

/**
 * Test connectivity to Supabase (both PostgreSQL tables and Storage Buckets).
 * Signed-out calls do not touch tables. The login screen must not treat a
 * 401 from an anonymous orders probe as "offline".
 */
export const checkSupabaseConnection = async () => {
  if (!isSupabaseConfigured()) {
    return {
      connected: false,
      databaseOnline: false,
      storageOnline: false,
      tablesExist: false,
      message: 'Supabase credentials are not configured in .env or settings.'
    };
  }

  const result = {
    connected: false,
    databaseOnline: false,
    storageOnline: false,
    tablesExist: false,
    storageBucket: null,
    message: '',
    error: null
  };

  try {
    const client = getSupabaseClient();
    let session = null;
    try {
      const { data } = await client.auth.getSession();
      session = data?.session || null;
    } catch {
      session = null;
    }
    if (!sessionCanReadTables(session)) {
      return {
        connected: false,
        skipped: true,
        databaseOnline: false,
        storageOnline: false,
        tablesExist: false,
        message: 'Signed out. Database tables are checked after sign-in.',
      };
    }

    // 1. Check PostgreSQL Database Connectivity. Bound the probe so a hung request
    // cannot leave the dashboard loader on "checking" for minutes.
    const { error: dbError } = await withTimeout(
      client.from('orders').select('count', { count: 'exact', head: true }),
      6000,
      'database health check'
    );
    
    if (dbError && (dbError.code === 'PGRST301' || dbError.code === 'PGRST204')) {
      result.connected = true;
      result.databaseOnline = true;
      result.tablesExist = false;
      result.message = 'Connected to Supabase project! (Tables need initialization via SQL schema)';
    } else if (dbError && dbError.code === '42P01') {
      result.connected = true;
      result.databaseOnline = true;
      result.tablesExist = false;
      result.message = 'Connected to Supabase! Table "orders" not yet created. Run the SQL schema script.';
    } else if (dbError) {
      result.connected = true;
      result.databaseOnline = true;
      result.tablesExist = true;
      result.error = dbError.message;
      result.message = `Connected to Supabase project (${dbError.message})`;
    } else {
      result.connected = true;
      result.databaseOnline = true;
      result.tablesExist = true;
      result.message = 'Successfully connected to Supabase database!';
    }

    // 2. Check Cloud Storage Buckets Connectivity once per session.
    const storageStatus = await probeStorageStatusOnce(client, withTimeout);
    result.storageOnline = storageStatus.storageOnline;
    result.storageBucket = storageStatus.storageBucket;

    return result;
  } catch (err) {
    return {
      connected: false,
      databaseOnline: false,
      storageOnline: false,
      tablesExist: false,
      error: err.message,
      message: err.message || 'Failed to establish connection with Supabase.'
    };
  }
};

/**
 * Save custom Supabase credentials across LocalStorage, SessionStorage, and Cookies
 * to ensure persistent reconnection across cache clears and browser sessions.
 * Automatically broadcasts a custom event to notify all components.
 */
export const saveSupabaseCredentials = (supabaseUrl, supabaseAnonKey) => {
  const trimmedUrl = (supabaseUrl || '').trim();
  const trimmedKey = (supabaseAnonKey || '').trim();

  if (trimmedUrl) {
    try { localStorage.setItem('samyak_supabase_url', trimmedUrl); } catch (e) {}
    try { sessionStorage.setItem('samyak_supabase_url', trimmedUrl); } catch (e) {}
    setCookie('samyak_supabase_url', trimmedUrl);
  } else {
    try { localStorage.removeItem('samyak_supabase_url'); } catch (e) {}
    try { sessionStorage.removeItem('samyak_supabase_url'); } catch (e) {}
    removeCookie('samyak_supabase_url');
  }

  if (trimmedKey) {
    try { localStorage.setItem('samyak_supabase_key', trimmedKey); } catch (e) {}
    try { sessionStorage.setItem('samyak_supabase_key', trimmedKey); } catch (e) {}
    setCookie('samyak_supabase_key', trimmedKey);
  } else {
    try { localStorage.removeItem('samyak_supabase_key'); } catch (e) {}
    try { sessionStorage.removeItem('samyak_supabase_key'); } catch (e) {}
    removeCookie('samyak_supabase_key');
  }

  // Invalidate cached client so the next query immediately uses the new credentials
  currentClientInstance = null;
  currentClientKey = '';

  // Notify the entire application of credential update
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      let evt = null;
      try {
        evt = new CustomEvent('supabase-credentials-changed', {
          detail: { configured: isSupabaseConfigured() }
        });
      } catch (e) {
        try {
          evt = document.createEvent('Event');
          evt.initEvent('supabase-credentials-changed', false, false);
        } catch (e2) {}
      }
      if (evt) {
        try { window.dispatchEvent(evt); } catch (e) {}
      }
    }
  } catch (err) {}
};

/**
 * Clear custom Supabase credentials from all local storages
 */
export const clearSupabaseCredentials = () => {
  try { localStorage.removeItem('samyak_supabase_url'); } catch (e) {}
  try { localStorage.removeItem('samyak_supabase_key'); } catch (e) {}
  try { sessionStorage.removeItem('samyak_supabase_url'); } catch (e) {}
  try { sessionStorage.removeItem('samyak_supabase_key'); } catch (e) {}
  removeCookie('samyak_supabase_url');
  removeCookie('samyak_supabase_key');

  currentClientInstance = null;
  currentClientKey = '';

  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      let evt = null;
      try {
        evt = new CustomEvent('supabase-credentials-changed', {
          detail: { configured: false }
        });
      } catch (e) {
        try {
          evt = document.createEvent('Event');
          evt.initEvent('supabase-credentials-changed', false, false);
        } catch (e2) {}
      }
      if (evt) {
        try { window.dispatchEvent(evt); } catch (e) {}
      }
    }
  } catch (err) {}
};
