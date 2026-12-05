import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import fixture from '../../fixtures/rag-documents.json' with { type: 'json' };
import { createApp } from '../../src/app.js';
import { createDb, isRagDbReady, migrationsFolder } from '../../src/db/index.js';
import { ingestBatch } from '../../src/ingest/contract.js';
import { createIngestHandler } from '../../src/ingest/handler.js';
import { demoEmbedder } from '../../src/rag/embed.js';
import { createSearchKnowledge } from '../../src/rag/search.js';

const connectionString = process.env.RAG_TEST_DATABASE_URL;

test('PostgreSQL pgvector : migration, ingestion et recherche', {
  skip: connectionString ? false : 'Définir RAG_TEST_DATABASE_URL vers une base PostgreSQL de test.',
}, async () => {
  assert.ok(connectionString);
  const { db, pool } = createDb(connectionString);
  try {
    await migrate(db, { migrationsFolder });
    const [article] = ingestBatch.parse(fixture).events;
    assert.ok(article);
    const source = { connector: 'legal', source_tool: 'e2e', source_id: randomUUID(), owner_user_id: article.owner_user_id };
    const token = randomUUID();
    const ingest = createIngestHandler(db, demoEmbedder);
    const app = createApp({ internalToken: token, isReady: () => isRagDbReady(db), ingest });
    assert.equal((await app.request('/readyz')).status, 200);
    try {
      const response = await app.request('/internal/ingest', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-token': token },
        body: JSON.stringify({ events: [{ ...article, ...source, metadata: { law: source.source_id } }], deleted: [] }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { accepted: 1, unchanged: 0, deleted: 0 });
      const [hit] = await createSearchKnowledge(db, demoEmbedder)({
        query: 'article 17', user: { id: '', email: '', domain: '' }, filters: { law: source.source_id }, k: 1,
      });
      assert.match(hit?.excerpt ?? '', /48 heures/);
    } finally {
      await ingest({ events: [], deleted: [source] });
    }
  } finally {
    await pool.end();
  }
});
