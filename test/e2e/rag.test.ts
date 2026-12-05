/**
 * Bout en bout : vrai PostgreSQL + pgvector, vrai modèle multilingual-e5-small, tout le RGPD.
 * Prérequis : `docker compose up -d`, `npm run models:download`, puis `npm run test:e2e`.
 * Le RGPD est lu depuis GDPR_JSON (par défaut ../rgpd-rag-service/data/gdpr-fr.json).
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createApp } from '../../src/app.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { CanonicalEvent } from '../../src/ingest/contract.js';
import { createIngestor } from '../../src/ingest/service.js';
import { E5Embedder } from '../../src/rag/embed.js';
import { createSearchKnowledge } from '../../src/rag/search.js';
import { PostgresKnowledgeStore } from '../../src/rag/store/postgres.js';
import { alice, article, eve, event, TOKEN } from '../helpers.js';

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgres://cortex:cortex@localhost:5433/core';
const GDPR_JSON = process.env.GDPR_JSON ?? new URL('../../../rgpd-rag-service/data/gdpr-fr.json', import.meta.url).pathname;
const skip = !process.env.RUN_E2E ? 'RUN_E2E not set' : !existsSync(GDPR_JSON) ? `missing ${GDPR_JSON}` : false;

type Paragraph = { kind: string; article: number | null; title: string; text: string; source_url: string };

/** Regroupe les paragraphes extraits en un événement par article, comme le fera l'ingestion juridique. */
function gdprArticles(): CanonicalEvent[] {
  const { chunks } = JSON.parse(readFileSync(GDPR_JSON, 'utf8')) as { chunks: Paragraph[] };
  const byArticle = new Map<number, Paragraph[]>();
  for (const p of chunks) if (p.kind === 'article' && p.article != null) byArticle.set(p.article, [...(byArticle.get(p.article) ?? []), p]);
  return [...byArticle.entries()].map(([num, ps]) => article('RGPD', String(num), ps[0]!.title, ps.map((p) => p.text).join('\n\n'), {
    source_url: ps[0]!.source_url,
  }));
}

/** Fiche CNIL (extrait) : en attendant son ingestion par l'integration-service. */
const cnilCv = article('CNIL', 'recrutement-conservation', 'CNIL - Recrutement : combien de temps conserver les CV des candidats ?', [
  "Lorsqu'un candidat n'est pas retenu, le recruteur peut conserver son CV et ses données pendant deux ans maximum après le dernier contact, sauf opposition du candidat.",
  'Le candidat doit être informé de cette conservation. Au-delà de deux ans, les données doivent être supprimées ou anonymisées.',
  "Si le candidat est recruté, les pièces du recrutement sont versées à son dossier administratif.",
].join('\n\n'), {
  source_tool: 'cnil',
  source_url: 'https://www.cnil.fr/fr/recrutement',
  metadata: { law: 'CNIL', article: 'recrutement-conservation', kind: 'guide' },
});

let store: PostgresKnowledgeStore;
let search: ReturnType<typeof createSearchKnowledge>;
let post: (body: unknown) => Response | Promise<Response>;

before(async () => {
  if (skip) return;
  await runMigrations(DATABASE_URL);
  store = new PostgresKnowledgeStore(DATABASE_URL);
  const embedder = new E5Embedder('Xenova/multilingual-e5-small', 384, { cacheDir: '.cache/models', offline: true });
  const app = createApp({ internalToken: TOKEN, store, ingest: createIngestor(store, embedder) });
  search = createSearchKnowledge(store, embedder);
  post = (body) => app.request('/internal/ingest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-token': TOKEN }, body: JSON.stringify(body) });
  const events = [...gdprArticles(), cnilCv];
  for (let i = 0; i < events.length; i += 200) {
    const res = await post({ events: events.slice(i, i + 200) });
    assert.equal(res.status, 200, await res.text());
  }
});

after(async () => { await store?.close(); });

test('the whole GDPR is indexed, re-sending it costs no embedding', { skip }, async () => {
  const articles = gdprArticles();
  assert.ok(articles.length >= 99, `only ${articles.length} articles`);
  const started = Date.now();
  const res = await (await post({ events: articles.slice(0, 200) })).json() as { accepted: number; unchanged: number };
  assert.equal(res.accepted, 0);
  assert.equal(res.unchanged, articles.length);
  assert.ok(Date.now() - started < 5_000);
});

test('« délai pour notifier une violation de données » → RGPD article 33 first, 34 in the results', { skip }, async () => {
  const hits = await search({ query: 'Sous quel délai doit-on notifier une violation de données personnelles ?', user: eve, k: 5 });
  assert.equal(hits[0]?.documentKey, 'legal:eurlex:RGPD:33', hits.map((h) => h.documentKey).join(', '));
  assert.ok(hits.some((h) => h.documentKey === 'legal:eurlex:RGPD:34'), hits.map((h) => h.documentKey).join(', '));
  assert.ok(hits[0]!.url?.includes('#art_33'));
});

test('« combien de temps peut-on garder un CV ? » → CNIL guide first', { skip }, async () => {
  const hits = await search({ query: 'combien de temps peut-on garder un CV ?', user: alice, k: 5 });
  assert.equal(hits[0]?.documentKey, 'legal:cnil:CNIL:recrutement-conservation', hits.map((h) => h.documentKey).join(', '));
});

test('exact legal references are found by full-text search (« article 17 »)', { skip }, async () => {
  const hits = await search({ query: 'article 17 droit à l effacement', user: eve, k: 3 });
  assert.equal(hits[0]?.documentKey, 'legal:eurlex:RGPD:17', hits.map((h) => h.documentKey).join(', '));
});

test('a private document never leaks to another user', { skip }, async () => {
  const secret = event({ source_id: 'e2e-secret', title: 'Incident Helios', content: 'Fuite de données chez Helios : 12 000 fiches clients exposées, notification CNIL à faire.' });
  await post({ events: [secret] });
  const mine = await search({ query: 'fuite de données Helios fiches clients', user: alice, k: 3 });
  assert.equal(mine[0]?.documentKey, 'google:google_drive:e2e-secret');
  const theirs = await search({ query: 'fuite de données Helios fiches clients', user: eve, k: 50 });
  assert.ok(theirs.every((h) => h.documentKey !== 'google:google_drive:e2e-secret'));
  await post({ events: [], deleted: [{ connector: 'google', source_tool: 'google_drive', source_id: 'e2e-secret', owner_user_id: 'u-alice' }] });
  assert.equal(await store.getDocument('google:google_drive:e2e-secret'), null);
});
