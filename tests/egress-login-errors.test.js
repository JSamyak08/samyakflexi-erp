import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';

await register(new URL('../scripts/resolve-js-hook.mjs', import.meta.url));

const {
  INVALID_CREDENTIALS_LOGIN_MESSAGE,
  SERVICE_UNAVAILABLE_LOGIN_MESSAGE,
  signInUser
} = await import('../src/services/authService.js');

function makeAuthClient(impl) {
  return {
    auth: {
      signInWithPassword: impl,
      async signOut() {}
    }
  };
}

test('7.6 signInUser classifies 402, 503/AuthRetryableFetchError, 0/network, and thrown errors as serviceUnavailable', async () => {
  const opts = {
    configured: () => true,
    loadProfile: async () => ({ id: 'u1', role: 'Admin' })
  };

  // HTTP 402 (egress quota restriction)
  const r402 = await signInUser('a@example.com', 'secret', {
    ...opts,
    client: makeAuthClient(async () => ({
      data: { user: null },
      error: { name: 'AuthApiError', status: 402, message: 'Quota exceeded' }
    }))
  });
  assert.equal(r402.success, false);
  assert.equal(r402.serviceUnavailable, true);
  assert.equal(r402.message, SERVICE_UNAVAILABLE_LOGIN_MESSAGE);

  // HTTP 503 / AuthRetryableFetchError
  const r503 = await signInUser('a@example.com', 'secret', {
    ...opts,
    client: makeAuthClient(async () => ({
      data: { user: null },
      error: { name: 'AuthRetryableFetchError', status: 503, message: 'Service Unavailable' }
    }))
  });
  assert.equal(r503.success, false);
  assert.equal(r503.serviceUnavailable, true);
  assert.equal(r503.message, SERVICE_UNAVAILABLE_LOGIN_MESSAGE);

  // status 0 / network failure
  const r0 = await signInUser('a@example.com', 'secret', {
    ...opts,
    client: makeAuthClient(async () => ({
      data: { user: null },
      error: { status: 0, message: 'Failed to fetch' }
    }))
  });
  assert.equal(r0.success, false);
  assert.equal(r0.serviceUnavailable, true);
  assert.equal(r0.message, SERVICE_UNAVAILABLE_LOGIN_MESSAGE);

  // Thrown error from signInWithPassword -> treated as service error
  const rThrow = await signInUser('a@example.com', 'secret', {
    ...opts,
    client: makeAuthClient(async () => { throw new TypeError('NetworkError'); })
  });
  assert.equal(rThrow.success, false);
  assert.equal(rThrow.serviceUnavailable, true);
  assert.equal(rThrow.message, SERVICE_UNAVAILABLE_LOGIN_MESSAGE);

  // status 400 invalid_credentials -> standard invalid credentials message and no serviceUnavailable
  const r400 = await signInUser('a@example.com', 'wrong', {
    ...opts,
    client: makeAuthClient(async () => ({
      data: { user: null },
      error: { name: 'AuthApiError', status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' }
    }))
  });
  assert.equal(r400.success, false);
  assert.equal(r400.serviceUnavailable, undefined);
  assert.equal(r400.message, INVALID_CREDENTIALS_LOGIN_MESSAGE);
});

test('7.6 AuthScreen does not increment failedAttempts when serviceUnavailable is true', () => {
  const src = fs.readFileSync(new URL('../src/components/AuthScreen.jsx', import.meta.url), 'utf8');
  assert.match(src, /else if \(response\?\.serviceUnavailable\)\s*\{\s*setError\(response\.message/);
  const svcIdx = src.indexOf('response?.serviceUnavailable');
  const failIdx = src.indexOf('const newCount = failedAttempts + 1;');
  assert.ok(svcIdx > 0 && failIdx > svcIdx);
});
