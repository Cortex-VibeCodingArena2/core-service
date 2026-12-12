import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeLlm } from '../src/agent/fake-llm.js';
import { DEMO_PROFILES } from '../src/agent/profiles.js';
import type { LlmClient } from '../src/agent/types.js';
import { createApp } from '../src/app.js';
import { answerCacheSize, clearAnswerCache, configureAnswerCache, getCachedAnswer, setCachedAnswer } from '../src/cache/answers.js';
import { MemoryGovernanceStore } from '../src/governance/store.js';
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

test('the development demo serves its same-origin script separately and stays disabled in production', async (t) => {
  const previous = process.env.NODE_ENV;
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  const options = { internalToken: TOKEN, agent: { llm: createFakeLlm(), search: async () => [] } };
  process.env.NODE_ENV = 'development';
  const dev = createApp(options);
  const page = await dev.request('/demo');
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.headers.get('content-security-policy') ?? '', /script-src[^;]*unsafe-inline/);
  assert.match(await page.text(), /<script src="\/demo\.js" defer><\/script>/);
  const script = await dev.request('/demo.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /^text\/javascript/);
  assert.match(await script.text(), /async function ask\(/);
  const users = await dev.request('/demo/users');
  assert.equal(users.status, 200);
  assert.deepEqual(await users.json(), Object.values(DEMO_PROFILES).map(({ id, name, team }) => ({ id, label: `${name} — ${team}` })));

  process.env.NODE_ENV = 'production';
  const prod = createApp(options);
  assert.equal((await prod.request('/demo')).status, 404);
  assert.equal((await prod.request('/demo.js')).status, 404);
  assert.equal((await prod.request('/demo/users')).status, 404);
});

test('end-to-end RAG + Agent: ingest populates searchKnowledge, streams /chat, and invalidates cache', async () => {
  clearAnswerCache();
  const store = new MemoryKnowledgeStore();
  const embedder = new HashEmbedder();
  const search = createSearchKnowledge(store, embedder);
  const app = createApp({
    internalToken: TOKEN,
    store,
    ingest: createIngestor(store, embedder),
    agent: { llm: createFakeLlm(), search, store },
  });

  const postIngest = (body: unknown) => app.request('/internal/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-token': TOKEN },
    body: JSON.stringify(body),
  });

  const thomas = DEMO_PROFILES['thomas']!;
  const doc = event({
    owner_user_id: thomas.id,
    source_id: 'cv-policy',
    title: 'Politique conservation CV',
    content: 'On conserve les CV des candidats non retenus pendant 2 ans maximum.',
    permissions: { visibility: 'domain', read_users: [thomas.id], read_emails: [thomas.email], read_roles: ['tech', 'dpo'], read_services: [] },
  });
  assert.equal((await postIngest({ events: [doc] })).status, 200);

  const chat = () => app.request('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': thomas.id, 'x-user-role': thomas.role, 'x-user-email': thomas.email },
    body: JSON.stringify({ message: 'Combien de temps on garde les CV ?' }),
  });

  const res1 = await chat();
  assert.equal(res1.status, 200);
  const sse1 = await res1.text();
  assert.match(sse1, /event: done/);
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

test('POST /challenge returns 404 and /chat SSE stream no longer emits challenge', async () => {
  clearAnswerCache();
  const store = new MemoryKnowledgeStore();
  const embedder = new HashEmbedder();
  const search = createSearchKnowledge(store, embedder);
  const app = createApp({
    internalToken: TOKEN,
    store,
    ingest: createIngestor(store, embedder),
    agent: { llm: createFakeLlm(), search, store },
  });

  const removedRes = await app.request('/challenge', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': 'camille', 'x-user-role': 'dpo' },
    body: JSON.stringify({ text: 'Export Drive avec IBAN' }),
  });
  assert.equal(removedRes.status, 404);

  const thomas = DEMO_PROFILES['thomas']!;
  const chatRes = await app.request('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': thomas.id, 'x-user-role': thomas.role, 'x-user-email': thomas.email },
    body: JSON.stringify({ message: 'Combien de temps on garde les CV ?' }),
  });
  assert.equal(chatRes.status, 200);
  const sse = await chatRes.text();
  assert.doesNotMatch(sse, /event: challenge/);
  const doneMatch = /event: done\ndata: (.+)/.exec(sse);
  assert.ok(doneMatch?.[1]);
  const doneData = JSON.parse(doneMatch[1]) as Record<string, unknown>;
  assert.equal('challenge' in doneData, false);
  assert.ok(Array.isArray(doneData['sources']));
  assert.ok(Array.isArray(doneData['skills']));
  assert.equal(typeof doneData['cached'], 'boolean');
  assert.ok(doneData['usage'] && typeof doneData['usage'] === 'object');
  clearAnswerCache();
});

test('branche search_processes sur le store de gouvernance dans /chat', async () => {
  const governance = new MemoryGovernanceStore(false);
  const received: string[] = [];
  const llm: LlmClient = {
    async *stream({ messages, tools }) {
      const result = messages.find((message) => message.role === 'tool' && message.name === 'search_processes');
      if (result) {
        received.push(result.content);
        yield { type: 'text', text: 'Commencez par relever les numéros de série.' };
        return;
      }
      assert.ok(tools.some((tool) => tool.function.name === 'search_processes'));
      yield {
        type: 'tool_calls',
        calls: [{
          id: 'recherche-inventaire',
          type: 'function',
          function: { name: 'search_processes', arguments: JSON.stringify({ query: 'inventaire des équipements' }) },
        }],
      };
    },
  };
  const app = createApp({ internalToken: TOKEN, governance, agent: { llm, search: async () => [] } });
  const headers = { 'content-type': 'application/json', 'x-user-id': 'alexandre', 'x-user-role': 'direction' };
  const create = await app.request('/processes', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      id: 'inventaire-equipements',
      title: 'Inventaire des équipements',
      department: 'Opérations',
      steps: ['Relever les numéros de série'],
    }),
  });
  assert.equal(create.status, 201);
  assert.equal((await app.request('/processes/inventaire-equipements/validate', { method: 'POST', headers })).status, 200);

  const chat = await app.request('/chat', {
    method: 'POST',
    headers: { ...headers, 'x-user-id': 'marc', 'x-user-role': 'tech' },
    body: JSON.stringify({ message: 'Comment faire l’inventaire des équipements ?' }),
  });
  assert.equal(chat.status, 200);
  const sse = await chat.text();
  assert.match(sse, /event: done/);
  assert.match(sse, /Commencez par relever les numéros de série/);
  assert.equal(received.length, 1);
  assert.match(received[0] ?? '', /^## Inventaire des équipements \(processus validé, version 1,/);
  assert.match(received[0] ?? '', /^1\. Relever les numéros de série$/m);
});

test('role permissions block treasury leak to tech while allowing finance and direction', async () => {
  const store = new MemoryKnowledgeStore();
  const embedder = new HashEmbedder();
  const search = createSearchKnowledge(store, embedder);
  const app = createApp({
    internalToken: TOKEN,
    store,
    ingest: createIngestor(store, embedder),
    agent: { llm: createFakeLlm(), search, store },
  });

  const treasuryDoc = event({
    owner_user_id: 'claire',
    source_id: 'tresorerie-t1',
    title: 'Trésorerie T1',
    content: 'Disponible : 184 250 €, projection février 162 400 €, seuil 150 000 €, dérive cloud +12 %.',
    permissions: { visibility: 'restricted', read_users: ['claire'], read_emails: ['claire@ajna.fr'], read_roles: ['direction', 'finance'], read_services: [] },
    metadata: { treasury_available_eur: 184250, treasury_projection_feb_eur: 162400, treasury_threshold_eur: 150000, cloud_drift_pct: 12 },
  });
  const sepsDoc = event({
    owner_user_id: 'marc',
    source_id: 'ticket-tech-042',
    content_type: 'ticket',
    author: { id: 'marc', name: 'Marc Lefèvre', email: 'marc.lefevre@ajna.fr', role: 'tech', service: 'Tech' },
    title: 'TECH-042 : Documenter l API facturation SEPA',
    content: 'Documenter les endpoints OpenAPI de facturation SEPA.',
    permissions: { visibility: 'domain', read_users: ['thomas'], read_emails: [], read_roles: ['tech', 'direction'], read_services: [] },
    metadata: { topic: 'Facturation SEPA', ticket_id: 'TECH-042', bus_factor_pct: 96 },
  });
  await app.request('/internal/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-token': TOKEN },
    body: JSON.stringify({ events: [treasuryDoc, sepsDoc] }),
  });

  // Non-fuite RAG et /insights/treasury pour Thomas (tech)
  const thomasHits = await search({ query: 'trésorerie 184 250', user: DEMO_PROFILES['thomas']!, filters: { corpus: 'internal' } });
  assert.ok(!thomasHits.some((p) => p.documentKey === 'google:google_drive:tresorerie-t1'));
  const forbidden = await app.request('/insights/treasury', { headers: { 'x-user-id': 'thomas', 'x-user-role': 'tech' } });
  assert.equal(forbidden.status, 403);

  // Accès autorisé pour Claire (finance) et Alexandre (direction via rôle)
  const alexHits = await search({ query: 'trésorerie 184 250', user: DEMO_PROFILES['alexandre']!, filters: { corpus: 'internal' } });
  assert.ok(alexHits.some((p) => p.documentKey === 'google:google_drive:tresorerie-t1'));
  const ok = await app.request('/insights/treasury', { headers: { 'x-user-id': 'claire', 'x-user-role': 'finance' } });
  assert.equal(ok.status, 200);
  const body = await ok.json() as { availableEur: number; projectionFebEur: number; thresholdEur: number };
  assert.deepEqual([body.availableEur, body.projectionFebEur, body.thresholdEur], [184250, 162400, 150000]);

  // Bus factor (Marc Lefèvre rouge à 96 %) & déduplication (TECH-042)
  const busRes = await (await app.request('/insights/bus-factor')).json() as { nodes: Array<{ topic: string; status: string; concentrationPct: number }> };
  assert.ok(busRes.nodes.some((n) => n.topic === 'Facturation SEPA' && n.status === 'red' && n.concentrationPct === 96));

  const dedupRes = await (await app.request('/insights/deduplicate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': 'thomas', 'x-user-role': 'tech' },
    body: JSON.stringify({ title: 'documenter l API facturation SEPA' }),
  })).json() as { hasDuplicate: boolean; candidates: Array<{ ticketId: string | null }> };
  assert.equal(dedupRes.hasDuplicate, true);
  assert.equal(dedupRes.candidates[0]?.ticketId, 'TECH-042');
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

// --- /chat : erreurs du LLM (ex. clé Mistral refusée en 401) ---

const CITED_PASSAGE = {
  documentKey: 'google:google_drive:cv-policy',
  title: 'Politique conservation CV',
  url: null,
  excerpt: 'On conserve les CV des candidats non retenus pendant 2 ans maximum.',
  score: 1,
  contentType: 'doc',
  author: 'alice@helios.fr',
  timestamp: '2026-12-01T00:00:00.000Z',
  metadata: {},
};

function chatWithLlm(llm: LlmClient) {
  const thomas = DEMO_PROFILES['thomas']!;
  const app = createApp({
    internalToken: TOKEN,
    // Le RAG renvoie un passage citable : une réponse partielle citant [S1] serait mise en cache si le code le permettait.
    agent: { llm, search: async () => [CITED_PASSAGE] },
  });
  return app.request('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': thomas.id, 'x-user-role': thomas.role, 'x-user-email': thomas.email },
    body: JSON.stringify({ message: 'Combien de temps on garde les CV ?' }),
  });
}

function parseSse(raw: string): Array<{ event: string; data: string }> {
  return raw.split('\n\n').filter((block) => block.trim() !== '').map((block) => ({
    event: /^event: (.*)$/m.exec(block)?.[1] ?? '',
    data: /^data: (.*)$/m.exec(block)?.[1] ?? '',
  }));
}

test('/chat: LLM qui échoue avant tout delta (401) → event: error agent_failed, flux fermé, rien en cache', async () => {
  clearAnswerCache();
  const originalError = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    const llm: LlmClient = {
      async *stream() {
        throw new Error('Mistral 401: {"message":"Unauthorized"}');
      },
    };
    const res = await chatWithLlm(llm);
    assert.equal(res.status, 200);
    const raw = await res.text(); // se résout seulement si le flux SSE est fermé
    const events = parseSse(raw);
    assert.deepEqual(events.map((e) => e.event), ['error']);
    assert.deepEqual(JSON.parse(events[0]!.data), { error: 'agent_failed' });
    // Le détail de l'erreur amont (corps du 401) ne fuit pas vers le client.
    assert.doesNotMatch(raw, /Mistral|Unauthorized|401/);
    assert.equal(logged.length, 1);
    assert.equal(answerCacheSize(), 0);
  } finally {
    console.error = originalError;
    clearAnswerCache();
  }
});

test('/chat: LLM qui émet un delta puis échoue → delta, puis event: error agent_failed, pas de done, réponse partielle jamais en cache', async () => {
  clearAnswerCache();
  const originalError = console.error;
  console.error = () => undefined;
  try {
    let calls = 0;
    const llm: LlmClient = {
      async *stream() {
        calls += 1;
        yield { type: 'text', text: 'Les CV sont conservés 2 ans [S1]' };
        throw new Error('Mistral stream interrupted');
      },
    };
    const res = await chatWithLlm(llm);
    assert.equal(res.status, 200);
    const raw = await res.text();
    const events = parseSse(raw);
    assert.deepEqual(events.map((e) => e.event), ['delta', 'error']);
    assert.deepEqual(JSON.parse(events[1]!.data), { error: 'agent_failed' });
    assert.doesNotMatch(raw, /event: done/);
    assert.doesNotMatch(raw, /interrupted/);
    assert.equal(answerCacheSize(), 0);

    // Même question ensuite : le LLM est rappelé (aucune réponse partielle servie depuis le cache).
    const retry = await chatWithLlm(llm);
    assert.equal(calls, 2);
    assert.deepEqual(parseSse(await retry.text()).map((e) => e.event), ['delta', 'error']);
    assert.equal(answerCacheSize(), 0);
  } finally {
    console.error = originalError;
    clearAnswerCache();
  }
});
