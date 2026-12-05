import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeLlm } from '../src/agent/fake-llm.js';
import { DEMO_PROFILES } from '../src/agent/profiles.js';
import { createApp } from '../src/app.js';
import { answerCacheSize, clearAnswerCache, configureAnswerCache, getCachedAnswer, setCachedAnswer } from '../src/cache/answers.js';
import { createIngestor } from '../src/ingest/service.js';
import { HashEmbedder } from '../src/rag/embed.js';
import { createSearchKnowledge } from '../src/rag/search.js';
import { MemoryKnowledgeStore } from '../src/rag/store/memory.js';
import type { KnowledgeStore } from '../src/rag/types.js';
import { alice, bob, event, TOKEN } from './helpers.js';

test('healthz, readyz and internal auth', async () => {
  let draining = false;
  const app = createApp({ internalToken: 'x'.repeat(40), isDraining: () => draining });
  assert.equal((await app.request('/healthz')).status, 200);
  assert.equal((await app.request('/readyz')).status, 200);
  assert.equal((await app.request('/internal/anything', { headers: { 'x-internal-token': 'nope' } })).status, 401);
  draining = true;
  assert.equal((await app.request('/readyz')).status, 503);
});

test('end-to-end RAG + Agent: ingest populates searchKnowledge and invalidates cached /chat answers on update', async () => {
  clearAnswerCache();
  const store = new MemoryKnowledgeStore();
  const embedder = new HashEmbedder();
  const search = createSearchKnowledge(store, embedder);
  const app = createApp({
    internalToken: TOKEN,
    store,
    ingest: createIngestor(store, embedder),
    agent: { llm: createFakeLlm(), search },
  });

  const postIngest = (body: unknown) => app.request('/internal/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-token': TOKEN },
    body: JSON.stringify(body),
  });

  const alex = DEMO_PROFILES['alex']!;
  const doc = event({
    owner_user_id: alex.id,
    source_id: 'cv-policy',
    title: 'Politique conservation CV',
    content: 'On conserve les CV des candidats non retenus pendant 2 ans maximum.',
    permissions: { visibility: 'domain', read_users: [alex.id], read_emails: [alex.email], read_roles: [], read_services: [] },
  });
  assert.equal((await postIngest({ events: [doc] })).status, 200);

  const chat = () => app.request('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': alex.id },
    body: JSON.stringify({ message: 'Combien de temps on garde les CV ?' }),
  });

  const res1 = await chat();
  assert.equal(res1.status, 200);
  const sse1 = await res1.text();
  assert.match(sse1, /"cached":false/);

  const res2 = await chat();
  const sse2 = await res2.text();
  assert.match(sse2, /"cached":true/);

  // Updating the ingested document triggers onDocumentsChanged -> evicts the cached answer.
  const updated = { ...doc, content: 'Nouvelle règle : conservation des CV limitée à 1 an.' };
  assert.equal((await postIngest({ events: [updated] })).status, 200);

  const res3 = await chat();
  const sse3 = await res3.text();
  assert.match(sse3, /"cached":false/);
  clearAnswerCache();
});

test('concurrent ingests for the same document preserve all owner grants', async () => {
  const base = new MemoryKnowledgeStore();
  const delayedStore: KnowledgeStore = {
    getDocument: async (key) => {
      await new Promise((r) => setTimeout(r, 15));
      return base.getDocument(key);
    },
    saveDocument: (d, c) => base.saveDocument(d, c),
    deleteDocument: (k) => base.deleteDocument(k),
    search: (q) => base.search(q),
    stats: () => base.stats(),
    ping: () => base.ping(),
    close: () => base.close(),
  };
  const ingest = createIngestor(delayedStore, new HashEmbedder());
  const eAlice = event({ owner_user_id: alice.id });
  const eBob = event({ owner_user_id: bob.id, permissions: { visibility: 'restricted', read_users: [bob.id], read_emails: [bob.email], read_roles: [], read_services: [] } });

  await Promise.all([ingest([eAlice], []), ingest([eBob], [])]);
  const stored = await base.getDocument('google:google_drive:doc-1');
  assert.ok(stored);
  assert.deepEqual(Object.keys(stored.grants).sort(), [alice.id, bob.id].sort());
});

test('answer cache bounds entries and evicts oldest after pruning expired', () => {
  clearAnswerCache();
  configureAnswerCache({ ttlSeconds: 60, maxEntries: 2 });
  const u = { id: 'u1', email: 'u1@example.com', domain: 'example.com' };
  const mk = (answer: string, createdAt = Date.now()) => ({
    answer, sources: [], skills: [], usage: { promptTokens: 1, completionTokens: 1, cachedTokens: 0 }, createdAt,
  });

  setCachedAnswer('question un', u, mk('a1'));
  setCachedAnswer('question deux', u, mk('a2'));
  setCachedAnswer('question trois', u, mk('a3'));
  assert.equal(answerCacheSize(), 2);
  assert.equal(getCachedAnswer('question un', u), undefined);
  assert.equal(getCachedAnswer('question trois', u)?.answer, 'a3');

  configureAnswerCache({ ttlSeconds: 3600, maxEntries: 500 });
  clearAnswerCache();
});
