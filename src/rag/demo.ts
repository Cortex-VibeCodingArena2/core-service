import fixture from '../../fixtures/rag-documents.json' with { type: 'json' };
import { openRagDb } from '../db/index.js';
import { embeddingEnv } from '../env.js';
import { ingestBatch } from '../ingest/contract.js';
import { createIngestHandler } from '../ingest/handler.js';
import { createEmbedder } from './embed.js';
import { createSearchKnowledge } from './search.js';

const [question = 'article 17', identity = 'visiteur'] = process.argv.slice(2);
const users = {
  visiteur: { id: 'visiteur', email: 'visiteur@externe.example', domain: 'externe.example' },
  lea: { id: 'lea', email: 'lea@helios.example', domain: 'helios.example' },
};
if (identity !== 'visiteur' && identity !== 'lea') throw new Error('Choisis visiteur ou lea.');

const embedder = createEmbedder(embeddingEnv.parse({
  ...process.env, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER ?? 'fake',
}));
const { db, close } = await openRagDb({ STORE: 'memory' });
try {
  await createIngestHandler(db, embedder)(ingestBatch.parse(fixture));
  const [best] = await createSearchKnowledge(db, embedder)({ query: question, user: users[identity] });
  if (!best) console.log('Aucun passage correspondant dans les documents accessibles.');
  else {
    console.log(best.excerpt);
    if (best.url) console.log(`\nSource : ${best.url}`);
  }
} finally {
  await close();
}
