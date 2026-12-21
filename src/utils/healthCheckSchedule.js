export const HEALTH_CHECK_INTERVAL_MS = 300000;

export function shouldRunVisibilityHealthCheck(lastCheckAt, now = Date.now(), intervalMs = HEALTH_CHECK_INTERVAL_MS) {
  if (!Number.isFinite(lastCheckAt) || lastCheckAt <= 0) return true;
  return (now - lastCheckAt) >= intervalMs;
}

/**
 * Coordinates 5-minute health-check polling and visibility-resume checks
 * without polling backgrounded/hidden tabs.
 */
export function startHealthCheckScheduler({
  runCheck,
  getLastCheckAt,
  intervalMs = HEALTH_CHECK_INTERVAL_MS,
  now = () => Date.now(),
  doc = typeof document !== 'undefined' ? document : null,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  if (typeof runCheck !== 'function') return () => {};

  const timer = setIntervalFn(() => {
    if (doc && doc.hidden) return;
    runCheck();
  }, intervalMs);

  const onVisibilityChange = () => {
    if (doc && doc.hidden) return;
    const last = typeof getLastCheckAt === 'function' ? getLastCheckAt() : 0;
    if (shouldRunVisibilityHealthCheck(last, now(), intervalMs)) {
      runCheck();
    }
  };

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', onVisibilityChange);
  }

  return () => {
    clearIntervalFn(timer);
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}
