import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  HEALTH_CHECK_INTERVAL_MS,
  startHealthCheckScheduler
} from '../src/utils/healthCheckSchedule.js';
import {
  probeStorageStatusOnce,
  resetSessionStorageProbeCache
} from '../src/services/supabaseClient.js';

test('7.4 & R2-Q8 health check interval is 300000, skips hidden ticks, guards visibilitychange, and updates ref on skipped', () => {
  assert.equal(HEALTH_CHECK_INTERVAL_MS, 300000);
  const appSrc = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(appSrc, /startHealthCheckScheduler/);
  assert.match(appSrc, /lastHealthCheckAtRef/);
  assert.match(appSrc, /if\s*\(res\?\.skipped\)\s*\{[\s\S]*?lastHealthCheckAtRef\.current\s*=\s*Date\.now\(\);\s*return;\s*\}/);

  let intervalCallback = null;
  let clearedTimer = null;
  const listeners = new Map();
  let currentNow = 1_000_000;
  let lastCheckAt = 1_000_000;
  let checkCount = 0;

  const fakeDoc = {
    hidden: false,
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); }
  };

  const cleanup = startHealthCheckScheduler({
    runCheck: () => {
      checkCount += 1;
      lastCheckAt = currentNow;
    },
    getLastCheckAt: () => lastCheckAt,
    intervalMs: HEALTH_CHECK_INTERVAL_MS,
    now: () => currentNow,
    doc: fakeDoc,
    setIntervalFn: (fn, ms) => {
      assert.equal(ms, 300000);
      intervalCallback = fn;
      return 42;
    },
    clearIntervalFn: (id) => { clearedTimer = id; }
  });

  // Tick while hidden does not call check
  fakeDoc.hidden = true;
  intervalCallback();
  assert.equal(checkCount, 0);

  // Tick while visible calls check
  fakeDoc.hidden = false;
  currentNow += 300000;
  intervalCallback();
  assert.equal(checkCount, 1);

  // visibilitychange before 5 minutes does not run check
  currentNow += 299999;
  listeners.get('visibilitychange')();
  assert.equal(checkCount, 1);

  // visibilitychange at >= 5 minutes runs check
  currentNow += 1;
  listeners.get('visibilitychange')();
  assert.equal(checkCount, 2);

  cleanup();
  assert.equal(clearedTimer, 42);
  assert.equal(listeners.size, 0);
});

test('7.4 & R2-Q9 storage probe runs only once per session including concurrent calls', async () => {
  resetSessionStorageProbeCache();
  let listBucketsCalls = 0;
  const client = {
    storage: {
      async listBuckets() {
        listBucketsCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return { data: [{ name: 'erp-files' }], error: null };
      },
      from() {
        return { async list() { return { data: [], error: null }; } };
      }
    }
  };

  const [first, second] = await Promise.all([
    probeStorageStatusOnce(client, (p) => p),
    probeStorageStatusOnce(client, (p) => p)
  ]);
  const third = await probeStorageStatusOnce(client, (p) => p);
  assert.deepEqual(first, { storageOnline: true, storageBucket: 'erp-files' });
  assert.deepEqual(second, { storageOnline: true, storageBucket: 'erp-files' });
  assert.deepEqual(third, { storageOnline: true, storageBucket: 'erp-files' });
  assert.equal(listBucketsCalls, 1);
  resetSessionStorageProbeCache();
});
