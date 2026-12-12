import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { createIngestor } from '../src/ingest/service.js';
import { HashEmbedder } from '../src/rag/embed.js';
import { createSearchKnowledge } from '../src/rag/search.js';
import { MemoryKnowledgeStore } from '../src/rag/store/memory.js';
import type { Embedder } from '../src/rag/embed.js';
import { alice, article, bob, eve, event, TOKEN } from './helpers.js';

function setup() {
  const store = new MemoryKnowledgeStore();
  const base = new HashEmbedder();
  let embedCalls = 0;
  const embedder: Embedder = {
    dim: base.dim,
    model: base.model,
    embedPassages: (t) => { embedCalls += t.length; return base.embedPassages(t); },
    embedQuery: (t) => base.embedQuery(t),
  };
  const changed: string[][] = [];
  const app = createApp({ internalToken: TOKEN, store, ingest: createIngestor(store, embedder), onDocumentsChanged: async (k) => { changed.push(k); } });
  const post = (body: unknown, token = TOKEN) => app.request('/internal/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-token': token },
    body: JSON.stringify(body),
  });
  return { store, app, post, changed, search: createSearchKnowledge(store, embedder), embedCalls: () => embedCalls };
}

test('rejects a wrong internal token', async () => {
  const { post } = setup();
  assert.equal((await post({ events: [] }, 'y'.repeat(40))).status, 401);
  assert.equal((await post({ events: [] }, '')).status, 401);
});

test('rejects the whole batch with the invalid indexes', async () => {
  const { post, store } = setup();
  const res = await post({ events: [event(), { ...event({ source_id: 'b' }), content_type: 'tweet' }] });
  assert.equal(res.status, 400);
  const body = await res.json() as { invalid: { index: number }[] };
  assert.deepEqual(body.invalid.map((i) => i.index), [1]);
  assert.equal((await store.stats()).documents, 0);
});

test('rejects batches over 200 events', async () => {
  const { post } = setup();
  assert.equal((await post({ events: Array.from({ length: 201 }, () => event()) })).status, 400);
});

test('idempotent: same content is not re-embedded, changed content is', async () => {
  const { post, embedCalls, store, changed } = setup();
  const e = event();
  assert.deepEqual(await (await post({ events: [e] })).json(), { accepted: 1, unchanged: 0, deleted: 0 });
  const calls = embedCalls();
  assert.deepEqual(await (await post({ events: [{ ...e, event_id: crypto.randomUUID() }] })).json(), { accepted: 0, unchanged: 1, deleted: 0 });
  assert.equal(embedCalls(), calls);
  assert.deepEqual(await (await post({ events: [{ ...e, content: 'Trois jours par semaine.' }] })).json(), { accepted: 1, unchanged: 0, deleted: 0 });
  assert.ok(embedCalls() > calls);
  assert.equal((await store.stats()).documents, 1);
  assert.deepEqual(changed, [['google:google_drive:doc-1'], ['google:google_drive:doc-1']]);
});

test('permissions: filtered before ranking, merged across owners, revoked on delete', async () => {
  const { post, search } = setup();
  const query = { query: 'télétravail deux jours', user: bob };
  await post({ events: [event()] });
  assert.equal((await search(query)).length, 0, 'bob cannot read alice private doc');
  assert.equal((await search({ ...query, user: alice })).length, 1);

  // Le même Doc vu par Bob (partagé avec lui) : un seul document, droits fusionnés.
  await post({ events: [event({ owner_user_id: 'u-bob', permissions: { visibility: 'restricted', read_users: ['u-bob'], read_emails: ['alice@helios.fr', 'BOB@helios.fr'], read_roles: [], read_services: [] } })] });
  const hits = await search(query);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.documentKey, 'google:google_drive:doc-1');
  assert.equal((await search({ ...query, user: eve })).length, 0);

  // Bob se déconnecte : Alice garde l'accès, Bob le perd.
  assert.deepEqual(await (await post({ events: [], deleted: [{ connector: 'google', source_tool: 'google_drive', source_id: 'doc-1', owner_user_id: 'u-bob' }] })).json(), { accepted: 0, unchanged: 0, deleted: 0 });
  assert.equal((await search(query)).length, 0);
  assert.equal((await search({ ...query, user: alice })).length, 1);

  // Alice aussi : document supprimé.
  assert.deepEqual(await (await post({ events: [], deleted: [{ connector: 'google', source_tool: 'google_drive', source_id: 'doc-1', owner_user_id: 'u-alice' }] })).json(), { accepted: 0, unchanged: 0, deleted: 1 });
  assert.equal((await search({ ...query, user: alice })).length, 0);
});

test('domain visibility follows the author domain', async () => {
  const { post, search } = setup();
  await post({ events: [event({ permissions: { visibility: 'domain', read_users: [], read_emails: [], read_roles: [], read_services: [] } })] });
  assert.equal((await search({ query: 'télétravail', user: bob })).length, 1);
  assert.equal((await search({ query: 'télétravail', user: eve })).length, 0);
});

test('regulations are public, filterable by law, and cite law + article', async () => {
  const { post, search } = setup();
  await post({ events: [
    article('RGPD', '33', "Notification à l'autorité de contrôle d'une violation de données à caractère personnel", 'En cas de violation de données à caractère personnel, le responsable du traitement notifie la violation à l autorité de contrôle dans les meilleurs délais et, si possible, 72 heures au plus tard.'),
    article('AI Act', '6', 'Règles relatives à la classification de systèmes d IA comme à haut risque', 'Un système d IA est considéré comme à haut risque.'),
  ] });
  const [top] = await search({ query: 'violation de données notifier autorité 72 heures', user: eve });
  assert.equal(top?.documentKey, 'legal:eurlex:RGPD:33');
  assert.deepEqual(top?.metadata, { law: 'RGPD', article: '33' });
  assert.ok(top?.excerpt.startsWith('RGPD, article 33'));
  const filtered = await search({ query: 'haut risque', user: eve, filters: { law: 'RGPD' } });
  assert.ok(filtered.every((p) => p.metadata.law === 'RGPD'));
});

test('readyz and healthz', async () => {
  const { app } = setup();
  assert.equal((await app.request('/healthz')).status, 200);
  assert.equal((await app.request('/readyz')).status, 200);
});

test('stale replay cannot restore revoked permissions or overwrite newer content', async () => {
  const { post, search } = setup();
  const newer = event({
    source_id: 'doc-stale',
    timestamp: '2026-12-05T10:00:00Z',
    ingested_at: '2026-12-05T10:00:00Z',
    content: 'Version récente confidentielle ZEPHYR.',
    permissions: { visibility: 'private', read_users: ['u-alice'], read_emails: [], read_roles: [], read_services: [] },
  });
  await post({ events: [newer] });

  const older = event({
    source_id: 'doc-stale',
    timestamp: '2026-12-01T10:00:00Z',
    ingested_at: '2026-12-01T10:00:00Z',
    content: 'Ancienne version publique ZEPHYR.',
    permissions: { visibility: 'domain', read_users: ['u-bob'], read_emails: ['bob@helios.fr'], read_roles: [], read_services: [] },
  });
  await post({ events: [older] });

  assert.equal((await search({ query: 'ZEPHYR', user: bob })).length, 0);
  const [hit] = await search({ query: 'ZEPHYR', user: alice });
  assert.match(hit?.excerpt ?? '', /Version récente/);
});

test('rejects colons in connector/source_tool, prevents empty user.id match, and reports 2-corpus stats', async () => {
  const { post, search, app } = setup();
  assert.equal((await post({ events: [event({ connector: 'bad:name' })] })).status, 400);

  await post({ events: [
    event({ source_id: 'internal-1', content: 'Note interne Helios sur le budget cloud.', permissions: { visibility: 'restricted', read_users: [''], read_emails: [], read_roles: [], read_services: [] } }),
    article('RGPD', '33', 'RGPD 33', 'Notification des violations de données sous 72 heures.'),
  ] });

  assert.equal((await search({ query: 'budget cloud', user: { id: '', email: '', domain: '' }, filters: { connector: 'google' } })).length, 0);
  assert.ok((await search({ query: 'budget cloud', user: { id: '', email: '', domain: '' } })).every((p) => p.documentKey !== 'google:google_drive:internal-1'));
  assert.equal((await search({ query: 'violation 72 heures', user: { id: '', email: '', domain: '' }, filters: { connector: 'legal' } })).length, 1);

  const statsRes = await app.request('/internal/rag/stats', { headers: { 'x-internal-token': TOKEN } });
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json() as { documents: number; chunks: number; corpora: Record<string, { documents: number; chunks: number }> };
  assert.equal(stats.documents, 2);
  assert.deepEqual(Object.keys(stats.corpora).sort(), ['google', 'legal']);
  assert.equal(stats.corpora.google?.documents, 1);
  assert.equal(stats.corpora.legal?.documents, 1);
});

test('ingestor uses KnowledgeStore.withDocumentLock when provided', async () => {
  const { createIngestor } = await import('../src/ingest/service.js');
  const { MemoryKnowledgeStore } = await import('../src/rag/store/memory.js');
  const { HashEmbedder } = await import('../src/rag/embed.js');

  const lockedKeys: string[] = [];
  const base = new MemoryKnowledgeStore();
  const store = Object.assign(Object.create(Object.getPrototypeOf(base)), base, {
    async withDocumentLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
      lockedKeys.push(key);
      return fn();
    },
  });
  const ingest = createIngestor(store, new HashEmbedder(384));
  await ingest([event({ source_id: 'lock-doc' })], []);
  assert.deepEqual(lockedKeys, ['google:google_drive:lock-doc']);
});

test('rejects a body over 8 MiB with 413 request_too_large (valid internal token)', async () => {
  const { post, store } = setup();
  const oversized = event({ content: 'x'.repeat(8 * 1024 * 1024 + 1) });
  const res = await post({ events: [oversized] });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: 'request_too_large' });
  assert.equal((await store.stats()).documents, 0);
});

test('checks the internal token before the body size (no 413 for an unauthenticated oversized body)', async () => {
  const { post } = setup();
  const res = await post({ events: [event({ content: 'x'.repeat(8 * 1024 * 1024 + 1) })] }, 'y'.repeat(40));
  assert.equal(res.status, 401);
});
