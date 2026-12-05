import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { openRagDatabase } from '../src/db/rag.ts';
import { seedDemoDocuments } from '../src/ingest/seed.ts';
import { answerFromPassages } from '../src/rag/answer.ts';
import { createSearchKnowledge } from '../src/rag/search.ts';

const visitor = { id: 'visiteur-demo', email: 'visiteur@externe.example', domain: 'externe.example' };
const lea = { id: 'lea-demo', email: 'lea@aurore.example', domain: 'aurore.example' };
let db: PGlite;
let searchKnowledge: ReturnType<typeof createSearchKnowledge>;

before(async () => {
  db = await openRagDatabase();
  await seedDemoDocuments(db);
  await seedDemoDocuments(db);
  searchKnowledge = createSearchKnowledge(db);
});

after(async () => {
  await db?.close();
});

test('le chargement répété laisse un passage par document et des vecteurs pgvector', async () => {
  const { rows } = await db.query('SELECT count(*)::int AS chunks, min(vector_dims(embedding)) AS dims FROM chunks');
  assert.deepEqual(rows, [{ chunks: 4, dims: 512 }]);
});

test('les deux classements retrouvent l’article 17 et la réponse cite sa source', async () => {
  const passages = await searchKnowledge({ query: 'article 17', user: visitor, k: 1 });
  assert.equal(passages.length, 1);
  assert.equal(passages[0].metadata.article, '17');
  assert.ok(passages[0].score > 1 / 61, 'l’article doit figurer dans les deux classements');
  const answer = await answerFromPassages('article 17', passages);
  assert.match(answer, /48 heures/);
  assert.match(answer, /aurore\.example\/reglement\/article-17/);
});

test('un résultat vectoriel reste possible sans mots communs avec la question', async () => {
  const [passage] = await searchKnowledge({ query: 'avertir fuite', user: visitor });
  assert.equal(passage.metadata.article, '17');
  assert.equal(passage.score, 1 / 61);
});

test('la recherche plein texte reste possible sans correspondance vectorielle', async () => {
  const [passage] = await searchKnowledge({ query: 'automatiques', user: visitor });
  assert.equal(passage.metadata.article, '24');
  assert.equal(passage.score, 1 / 61);
});

test('les droits par adresse, identifiant et domaine contrôlent les passages rendus', async () => {
  const query = 'OPALINE-739';
  const staffResults = await searchKnowledge({ query, user: lea });
  assert.match(staffResults[0].excerpt, /OPALINE-739/);
  const auditor = { ...visitor, id: 'auditeur-demo' };
  assert.equal((await searchKnowledge({ query, user: auditor }))[0].documentKey, staffResults[0].documentKey);
  assert.deepEqual(await searchKnowledge({ query, user: visitor }), []);
  assert.match((await searchKnowledge({ query: 'ZEPHYR', user: lea }))[0].excerpt, /ZEPHYR/);
  assert.deepEqual(await searchKnowledge({ query: 'ZEPHYR', user: visitor }), []);
});

test('un filtre restrictif donne une réponse sans source', async () => {
  const passages = await searchKnowledge({
    query: 'article 17',
    user: visitor,
    filters: { contentType: ['doc'], law: 'Règlement fictif d’Aurore' },
  });
  assert.deepEqual(passages, []);
  assert.equal(await answerFromPassages('article 17', passages), 'Aucun passage correspondant dans les documents accessibles.');
});

test('la génération locale reçoit uniquement le contexte récupéré et conserve ses sources', async (t) => {
  const question = 'article 17';
  const passages = await searchKnowledge({ query: question, user: visitor, k: 1 });
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    const request = JSON.parse(String(init.body));
    assert.equal(request.model, 'model-test');
    assert.equal(request.stream, false);
    assert.deepEqual(JSON.parse(request.messages[1].content), {
      question,
      context: [{ title: passages[0].title, excerpt: passages[0].excerpt }],
    });
    return Response.json({ message: { content: 'Le délai est de 48 heures.' } });
  });
  const answer = await answerFromPassages(question, passages, 'model-test');
  assert.match(answer, /Le délai est de 48 heures/);
  assert.match(answer, /aurore\.example\/reglement\/article-17/);
  assert.equal(fetchMock.mock.callCount(), 1);
  await answerFromPassages(question, [], 'model-test');
  assert.equal(fetchMock.mock.callCount(), 1);
});
