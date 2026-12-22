import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

await register(new URL('../scripts/resolve-js-hook.mjs', import.meta.url));

const {
  SIGNED_URL_CACHE_KEY,
  SIGNED_URL_MIN_REMAINING_MS,
  SIGNED_URL_TTL_SECONDS,
  createStorageService
} = await import('../src/services/supabaseStorageService.js');

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    dump: () => Object.fromEntries(store.entries())
  };
}

function createFakeStorageClient({ delayMs = 0 } = {}) {
  const signCalls = [];
  return {
    signCalls,
    storage: {
      from(bucket) {
        return {
          async list() {
            return { data: [], error: null };
          },
          async createSignedUrl(path, expiresIn, options) {
            signCalls.push({ bucket, path, expiresIn, options });
            if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
            const suffix = options?.transform ? 'thumb' : 'orig';
            return {
              data: { signedUrl: `https://example.supabase.co/signed/${bucket}/${path}?t=${suffix}&n=${signCalls.length}` },
              error: null
            };
          }
        };
      }
    }
  };
}

test('7.1 signed-URL cache hits without re-signing and reloads from localStorage', async () => {
  const currentNow = 1_700_000_000_000;
  const storage = createMemoryStorage();
  const client1 = createFakeStorageClient();
  const svc1 = createStorageService({
    getClient: () => client1,
    isConfigured: () => true,
    getStorage: () => storage,
    now: () => currentNow
  });

  const url = 'https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/A_1.png';
  const signed1 = await svc1.resolveReadableUrl(url);
  assert.equal(client1.signCalls.length, 1);
  assert.equal(client1.signCalls[0].expiresIn, SIGNED_URL_TTL_SECONDS);

  // In-memory hit
  const signed2 = await svc1.resolveReadableUrl(url);
  assert.equal(signed2, signed1);
  assert.equal(client1.signCalls.length, 1);

  // New service instance (simulating page reload) reads localStorage without signing
  const client2 = createFakeStorageClient();
  const svc2 = createStorageService({
    getClient: () => client2,
    isConfigured: () => true,
    getStorage: () => storage,
    now: () => currentNow + 60_000
  });
  const signed3 = await svc2.resolveReadableUrl(url);
  assert.equal(signed3, signed1);
  assert.equal(client2.signCalls.length, 0);
});

test('7.1 entry with less than 1 hour left is re-signed and expired entries are evicted', async () => {
  const currentNow = 1_700_000_000_000;
  const initialCache = {
    'erp-files|artwork/near.png|orig': { u: 'https://signed/near-old', exp: currentNow + SIGNED_URL_MIN_REMAINING_MS - 1 },
    'erp-files|artwork/expired.png|orig': { u: 'https://signed/expired', exp: currentNow - 5000 }
  };
  const storage = createMemoryStorage({
    [SIGNED_URL_CACHE_KEY]: JSON.stringify(initialCache)
  });
  const client = createFakeStorageClient();
  const svc = createStorageService({
    getClient: () => client,
    isConfigured: () => true,
    getStorage: () => storage,
    now: () => currentNow
  });

  const refreshed = await svc.resolveReadableUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/near.png');
  assert.equal(client.signCalls.length, 1);
  assert.notEqual(refreshed, 'https://signed/near-old');

  const persisted = JSON.parse(storage.getItem(SIGNED_URL_CACHE_KEY));
  assert.equal(persisted['erp-files|artwork/expired.png|orig'], undefined);
  assert.equal(persisted['erp-files|artwork/near.png|orig'].u, refreshed);
});

test('7.1 cache is capped at 500 entries and evicts the soonest-expiring first', async () => {
  const currentNow = 1_700_000_000_000;
  const seed = {};
  for (let i = 1; i <= 500; i += 1) {
    seed[`erp-files|artwork/item-${i}.png|orig`] = {
      u: `https://signed/item-${i}`,
      exp: currentNow + 7_200_000 + i * 1000
    };
  }
  const storage = createMemoryStorage({ [SIGNED_URL_CACHE_KEY]: JSON.stringify(seed) });
  const client = createFakeStorageClient();
  const svc = createStorageService({
    getClient: () => client,
    isConfigured: () => true,
    getStorage: () => storage,
    now: () => currentNow
  });

  await svc.resolveReadableUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/item-501.png');
  assert.equal(svc._getCacheSizeForTest(), 500);
  const persisted = JSON.parse(storage.getItem(SIGNED_URL_CACHE_KEY));
  assert.equal(Object.keys(persisted).length, 500);
  assert.equal(persisted['erp-files|artwork/item-1.png|orig'], undefined);
  assert.ok(persisted['erp-files|artwork/item-2.png|orig']);
  assert.ok(persisted['erp-files|artwork/item-501.png|orig']);
});

test('7.1 corrupt JSON, throwing localStorage, and QuotaExceededError do not throw', async () => {
  const currentNow = 1_700_000_000_000;
  const corruptStorage = createMemoryStorage({ [SIGNED_URL_CACHE_KEY]: '{not-valid-json' });
  const client1 = createFakeStorageClient();
  const svc1 = createStorageService({
    getClient: () => client1,
    isConfigured: () => true,
    getStorage: () => corruptStorage,
    now: () => currentNow
  });
  const res1 = await svc1.resolveReadableUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/corrupt.png');
  assert.match(res1, /signed\/erp-files\/artwork\/corrupt\.png/);

  const quotaStorage = {
    getItem() { throw new Error('storage blocked'); },
    setItem() { const err = new Error('QuotaExceededError'); err.name = 'QuotaExceededError'; throw err; },
    removeItem() { throw new Error('storage blocked'); }
  };
  const client2 = createFakeStorageClient();
  const svc2 = createStorageService({
    getClient: () => client2,
    isConfigured: () => true,
    getStorage: () => quotaStorage,
    now: () => currentNow
  });
  const a = await svc2.resolveReadableUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/memonly.png');
  const b = await svc2.resolveReadableUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/memonly.png');
  assert.equal(a, b);
  assert.equal(client2.signCalls.length, 1);
  assert.doesNotThrow(() => svc2.clearSignedUrlCache());
});

test('7.1 two concurrent calls share one createSignedUrl call and orig/thumb cache separately', async () => {
  const currentNow = 1_700_000_000_000;
  const storage = createMemoryStorage();
  const client = createFakeStorageClient({ delayMs: 25 });
  const svc = createStorageService({
    getClient: () => client,
    isConfigured: () => true,
    getStorage: () => storage,
    now: () => currentNow
  });

  const url = 'https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/Concurrent_1.png';
  const [u1, u2] = await Promise.all([svc.resolveReadableUrl(url), svc.resolveReadableUrl(url)]);
  assert.equal(u1, u2);
  assert.equal(client.signCalls.length, 1);

  const thumb = await svc.resolveThumbnailUrl(url);
  assert.equal(client.signCalls.length, 2);
  assert.notEqual(thumb, u1);
  const persisted = JSON.parse(storage.getItem(SIGNED_URL_CACHE_KEY));
  assert.ok(persisted['erp-files|artwork/Concurrent_1.png|orig']);
  assert.ok(persisted['erp-files|artwork/Concurrent_1.png|thumb']);
});

test('R2-Q5 stray % in storage URL does not reject resolveReadableUrl or resolveThumbnailUrl', async () => {
  const client = createFakeStorageClient();
  const svc = createStorageService({
    getClient: () => client,
    isConfigured: () => true,
    getStorage: () => createMemoryStorage(),
    now: () => 1_700_000_000_000
  });
  const badUrl = 'https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/100%_proof.png';
  const orig = await svc.resolveReadableUrl(badUrl);
  const thumb = await svc.resolveThumbnailUrl(badUrl);
  assert.match(orig, /signed\/erp-files\/artwork\/100%_proof\.png\?t=orig/);
  assert.match(thumb, /signed\/erp-files\/artwork\/100%_proof\.png\?t=thumb/);
});
