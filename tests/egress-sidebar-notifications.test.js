import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SIDEBAR_NOTIFICATIONS_CACHE_TTL_MS,
  createSidebarNotificationsLoader
} from '../src/services/sidebarNotifications.js';

test('7.5 concurrent fetchLatestNotifications share one query, cache for 60s, and force=true refetches', async () => {
  let currentNow = 5_000_000;
  let queryCount = 0;
  const loader = createSidebarNotificationsLoader({
    now: () => currentNow,
    ttlMs: SIDEBAR_NOTIFICATIONS_CACHE_TTL_MS,
    runQuery: async () => {
      queryCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { rows: [{ id: `n-${queryCount}`, payload: {} }], warning: '' };
    }
  });

  // Two concurrent calls make one query
  const [r1, r2] = await Promise.all([
    loader.fetchLatestNotifications(),
    loader.fetchLatestNotifications()
  ]);
  assert.equal(queryCount, 1);
  assert.deepEqual(r1, r2);

  // Second call within 60 s makes no query
  currentNow += 59_000;
  const r3 = await loader.fetchLatestNotifications();
  assert.equal(queryCount, 1);
  assert.equal(r3.rows[0].id, 'n-1');

  // force: true makes a new query
  const r4 = await loader.fetchLatestNotifications({ force: true });
  assert.equal(queryCount, 2);
  assert.equal(r4.rows[0].id, 'n-2');
});

test('R2-Q2 generation guard stops slow non-forced query from overwriting forced result and clearCache prevents stale cache fill', async () => {
  let currentNow = 6_000_000;
  const resolvers = [];
  const loader = createSidebarNotificationsLoader({
    now: () => currentNow,
    ttlMs: SIDEBAR_NOTIFICATIONS_CACHE_TTL_MS,
    runQuery: () => new Promise((resolve) => { resolvers.push(resolve); })
  });

  // Slow unforced query starts first
  const slowPromise = loader.fetchLatestNotifications();
  // Forced query starts while slow is in flight
  const forcedPromise = loader.fetchLatestNotifications({ force: true });
  assert.equal(resolvers.length, 2);

  // Forced resolves first with newer data
  resolvers[1]({ rows: [{ id: 'forced-new', payload: {} }], warning: '' });
  const forcedRes = await forcedPromise;
  assert.equal(forcedRes.rows[0].id, 'forced-new');

  // Slow resolves afterward -> returned to caller, but must NOT overwrite cached forced result
  resolvers[0]({ rows: [{ id: 'slow-old', payload: {} }], warning: '' });
  const slowRes = await slowPromise;
  assert.equal(slowRes.rows[0].id, 'slow-old');

  const cached = await loader.fetchLatestNotifications();
  assert.equal(cached.rows[0].id, 'forced-new');

  // Query in flight during clearCache must NOT repopulate cache when it finishes
  const preClearPromise = loader.fetchLatestNotifications({ force: true });
  loader.clearCache();
  resolvers[2]({ rows: [{ id: 'stale-pre-clear', payload: {} }], warning: '' });
  await preClearPromise;

  const afterClearPromise = loader.fetchLatestNotifications();
  assert.equal(resolvers.length, 4);
  resolvers[3]({ rows: [{ id: 'fresh-post-clear', payload: {} }], warning: '' });
  const fresh = await afterClearPromise;
  assert.equal(fresh.rows[0].id, 'fresh-post-clear');
});

test('7.5 & F3 ConsumptionRevertNotices uses [isAdmin] and App.jsx clears caches on SIGNED_OUT and handleLogout', () => {
  const src = fs.readFileSync(new URL('../src/components/ConsumptionRevertNotices.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /,\s*\[currentUser\]\)/);
  assert.match(src, /const isAdmin = userHasRole\(currentUser, 'Admin'\);/);
  assert.match(src, /,\s*\[isAdmin\]\)/);
  assert.match(src, /fetchLatestNotifications\(\{\s*force\s*\}\)/);

  const appSrc = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(appSrc, /function clearSignedOutCaches\(\)\s*\{\s*try\s*\{\s*clearSignedUrlCache\(\);[\s\S]*?clearSidebarNotificationsCache\(\);/);
  assert.match(appSrc, /if\s*\(event\s*===\s*'SIGNED_OUT'\)\s*\{\s*clearSignedOutCaches\(\);/);
  assert.match(appSrc, /const handleLogout\s*=\s*\(\)\s*=>\s*\{\s*clearSignedOutCaches\(\);/);
});
