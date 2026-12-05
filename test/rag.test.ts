import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { sql } from 'drizzle-orm';
import fixture from '../fixtures/rag-documents.json' with { type: 'json' };
import { createApp } from '../src/app.js';
import { isRagDbReady, openRagDb } from '../src/db/index.js';
import { ingestBatch } from '../src/ingest/contract.js';
import { createIngestHandler } from '../src/ingest/handler.js';
import { chunkContent } from '../src/rag/chunk.js';
import { demoEmbedder } from '../src/rag/embed.js';
import { createSearchKnowledge } from '../src/rag/search.js';

const batch = ingestBatch.parse(fixture);
const visitor = { id: 'visiteur', email: 'visiteur@externe.example', domain: 'externe.example' };
const lea = { id: 'lea', email: 'lea@helios.example', domain: 'helios.example' };
const token = 'fictitious-internal-token-for-tests';
const changed: string[][] = [];
let vectorized = 0;
const embedder = {
  ...demoEmbedder,
  async embed(texts: string[], kind: 'query' | 'passage') {
    if (kind === 'passage') vectorized += texts.length;
    return demoEmbedder.embed(texts, kind);
  },
};
let connection: Awaited<ReturnType<typeof openRagDb>>;
let search: ReturnType<typeof createSearchKnowledge>;
let app: ReturnType<typeof createApp>;

before(async () => {
  connection = await openRagDb({ STORE: 'memory' });
  const { db } = connection;
  search = createSearchKnowledge(db, embedder);
  const ingest = createIngestHandler(db, embedder, async (keys) => { changed.push(keys); });
  app = createApp({ internalToken: token, isReady: () => isRagDbReady(db), ingest });
});

after(async () => { await connection?.close(); });

function push(body: unknown, secret = token) {
  return app.request('/internal/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-token': secret },
    body: JSON.stringify(body),
  });
}

test('la route interne authentifie, valide et indexe le lot canonique une fois', async () => {
  assert.equal((await app.request('/readyz')).status, 200);
  assert.equal((await push(batch, 'incorrect')).status, 401);
  const bad = await push({ events: [batch.events[0], {}], deleted: [] });
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).issues.some(({ path }: { path: unknown[] }) => path[0] === 'events' && path[1] === 1));
  assert.deepEqual(await (await push(batch)).json(), { accepted: 4, unchanged: 0, deleted: 0 });
  assert.deepEqual(await (await push(batch)).json(), { accepted: 0, unchanged: 4, deleted: 0 });
  assert.equal(vectorized, 4);
  assert.equal(changed.length, 1);
  const result = await connection.db.execute(sql`select count(*)::int as count, min(vector_dims(embedding)) as dim from chunks`);
  assert.deepEqual(result.rows, [{ count: 4, dim: 384 }]);
});

test('les classements textuel et vectoriel retrouvent et citent l’article 17', async () => {
  const [exact] = await search({ query: 'article 17', user: visitor, k: 1 });
  assert.ok(exact);
  assert.equal(exact.metadata.article, '17');
  assert.ok(exact.score > 1 / 61);
  assert.match(exact.excerpt, /48 heures/);
  assert.match(exact.url ?? '', /article-17$/);
  const [semantic] = await search({ query: 'avertir fuite', user: visitor });
  assert.ok(semantic);
  assert.equal(semantic.metadata.article, '17');
  assert.equal(semantic.score, 1 / 61);
  const [lexical] = await search({ query: 'automatiques', user: visitor });
  assert.ok(lexical);
  assert.equal(lexical.metadata.article, '24');
  assert.equal(lexical.score, 1 / 61);
  assert.deepEqual(await search({ query: 'article 17', user: visitor, filters: { contentType: ['doc'] } }), []);
  assert.equal((await search({ query: 'article 17', user: visitor, filters: { connector: 'legal', law: 'Règlement fictif d’Aurore' } }))[0]?.metadata.article, '17');
});

test('les droits sont appliqués par adresse, identifiant et domaine', async () => {
  const query = 'OPALINE-739';
  const [staff] = await search({ query, user: lea });
  assert.ok(staff);
  assert.match(staff.excerpt, /OPALINE-739/);
  assert.equal((await search({ query, user: { ...visitor, id: 'auditeur-demo' } }))[0]?.documentKey, staff.documentKey);
  assert.deepEqual(await search({ query, user: visitor }), []);
  assert.match((await search({ query: 'ZEPHYR', user: lea }))[0]?.excerpt ?? '', /ZEPHYR/);
  assert.deepEqual(await search({ query: 'ZEPHYR', user: visitor }), []);
});

test('la suppression isole chaque propriétaire et les permissions changent sans réindexation', async () => {
  const original = batch.events[2];
  assert.ok(original);
  const { connector, source_tool, source_id, owner_user_id } = original;
  const source = { connector, source_tool, source_id };
  const shared = {
    ...original, owner_user_id: 'second-owner',
    permissions: { ...original.permissions, read_users: [visitor.id], read_emails: [] },
  };
  assert.deepEqual(await (await push({ events: [shared], deleted: [] })).json(), { accepted: 1, unchanged: 0, deleted: 0 });
  const query = 'OPALINE-739';
  assert.equal((await search({ query, user: visitor })).length, 1);
  assert.deepEqual(await (await push({ events: [], deleted: [{ ...source, owner_user_id: shared.owner_user_id }] })).json(),
    { accepted: 0, unchanged: 0, deleted: 1 });
  assert.deepEqual(await search({ query, user: visitor }), []);
  assert.equal((await search({ query, user: lea })).length, 1);
  assert.deepEqual(await (await push({ events: [], deleted: [{ ...source, owner_user_id }] })).json(),
    { accepted: 0, unchanged: 0, deleted: 1 });
  assert.deepEqual(await search({ query, user: lea }), []);
  assert.equal(vectorized, 4);
  assert.deepEqual(changed.at(-1), ['google:google_drive:fiche-orion']);
});

test('un document long est découpé et un article ordinaire tient en un passage', () => {
  const [article, , document] = batch.events;
  assert.ok(article && document);
  assert.equal(chunkContent(article).length, 1);
  const long = { ...document, content: 'Document long avec plusieurs mots.\n\n'.repeat(160) + 'Dernier paragraphe.' };
  const parts = chunkContent(long);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.startsWith(long.title ?? '') && part.length < 1_700));
  assert.match(parts.at(-1) ?? '', /Dernier paragraphe\.$/);
});

test('un lot ancien rejoué ne rétablit pas les droits révoqués', async () => {
  const original = batch.events[3];
  assert.ok(original);
  const noDomainAccess = {
    ...original, ingested_at: '2026-03-01T00:00:00Z',
    permissions: { ...original.permissions, visibility: 'private' },
  };
  assert.deepEqual(await (await push({ events: [noDomainAccess], deleted: [] })).json(),
    { accepted: 1, unchanged: 0, deleted: 0 });
  assert.deepEqual(await (await push({ events: [original], deleted: [] })).json(),
    { accepted: 0, unchanged: 1, deleted: 0 });
  assert.deepEqual(await search({ query: 'ZEPHYR', user: lea }), []);
  assert.equal(vectorized, 4);
});
