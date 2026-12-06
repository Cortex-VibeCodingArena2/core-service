import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLlm, resolveProvider } from '../src/agent/llm.js';
import { createReadWriteDb } from '../src/db/index.js';
import { coreEnv } from '../src/env.js';

const INTERNAL_TOKEN = 't'.repeat(32);

test('memory mode needs no database and normalizes optional LLM settings', () => {
  const env = coreEnv.parse({ STORE: 'memory', INTERNAL_TOKEN, PORT: '3004', EMBEDDING_OFFLINE: 'true', LLM_API_KEY: '  ' });
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.LLM_API_KEY, undefined);
  assert.equal(env.PORT, 3004);
  assert.equal(env.EMBEDDING_OFFLINE, true);
});

test('postgres requires a PostgreSQL URL and all stores require an internal token', () => {
  const missing = coreEnv.safeParse({ INTERNAL_TOKEN });
  assert.equal(missing.success, false);
  assert.deepEqual(missing.error?.issues.map((issue) => issue.path), [['DATABASE_URL']]);
  assert.equal(coreEnv.safeParse({ INTERNAL_TOKEN, DATABASE_URL: 'https://example.test/db' }).success, false);
  assert.equal(coreEnv.safeParse({ STORE: 'memory', INTERNAL_TOKEN: 'short' }).success, false);
  assert.equal(coreEnv.parse({ INTERNAL_TOKEN, DATABASE_URL: 'postgresql://127.0.0.1/core_test' }).STORE, 'postgres');
});

test('selects the LLM provider without contacting a remote service', () => {
  const local = coreEnv.parse({ STORE: 'memory', INTERNAL_TOKEN });
  assert.equal(resolveProvider(local), 'fake');
  assert.equal(typeof createLlm(local).stream, 'function');
  assert.throws(() => createLlm({ ...local, LLM_PROVIDER: 'mistral' }), /exige LLM_API_KEY/);

  const withKey = { ...local, LLM_API_KEY: 'test-key' };
  assert.equal(resolveProvider(withKey), 'mistral');
  assert.equal(typeof createLlm(withKey).stream, 'function');
  assert.equal(resolveProvider({ ...withKey, LLM_PROVIDER: 'fake' }), 'fake');
});

test('supports AUTO_MIGRATE and DATABASE_READ_URL for read-replica routing', async () => {
  const defaults = coreEnv.parse({ INTERNAL_TOKEN, DATABASE_URL: 'postgresql://127.0.0.1/core_rw' });
  assert.equal(defaults.AUTO_MIGRATE, true);
  assert.equal(defaults.DATABASE_READ_URL, undefined);

  const replicaEnv = coreEnv.parse({
    INTERNAL_TOKEN,
    DATABASE_URL: 'postgresql://127.0.0.1/core_rw',
    DATABASE_READ_URL: 'postgresql://127.0.0.1/core_ro',
    AUTO_MIGRATE: 'false',
  });
  assert.equal(replicaEnv.AUTO_MIGRATE, false);
  assert.equal(replicaEnv.DATABASE_READ_URL, 'postgresql://127.0.0.1/core_ro');
  assert.equal(coreEnv.safeParse({
    INTERNAL_TOKEN,
    DATABASE_URL: 'postgresql://127.0.0.1/core_rw',
    DATABASE_READ_URL: 'https://invalid.example/ro',
  }).success, false);

  const same = createReadWriteDb('postgresql://127.0.0.1/core_rw', 'postgresql://127.0.0.1/core_rw');
  assert.equal(same.readPool, null);
  assert.equal(same.readDb, same.db);
  await same.close();

  const split = createReadWriteDb('postgresql://127.0.0.1/core_rw', 'postgresql://127.0.0.1/core_ro');
  assert.notEqual(split.readPool, null);
  assert.notEqual(split.readDb, split.db);
  await split.close();
});
