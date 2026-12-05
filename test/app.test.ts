import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.js';

test('healthz, readyz and internal auth', async () => {
  let draining = false;
  const app = createApp({ internalToken: 'x'.repeat(40), isDraining: () => draining });
  assert.equal((await app.request('/healthz')).status, 200);
  assert.equal((await app.request('/readyz')).status, 200);
  assert.equal((await app.request('/internal/anything', { headers: { 'x-internal-token': 'nope' } })).status, 401);
  draining = true;
  assert.equal((await app.request('/readyz')).status, 503);
});
