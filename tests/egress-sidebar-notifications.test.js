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

test('7.5 ConsumptionRevertNotices depends on [isAdmin], not [currentUser]', () => {
  const src = fs.readFileSync(new URL('../src/components/ConsumptionRevertNotices.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /,\s*\[currentUser\]\)/);
  assert.match(src, /const isAdmin = userHasRole\(currentUser, 'Admin'\);/);
  assert.match(src, /,\s*\[isAdmin\]\)/);
  assert.match(src, /fetchLatestNotifications\(\{\s*force\s*\}\)/);
});
