import { readFile } from 'node:fs/promises';
import { ingestBatch } from '../ingest/contract.js';
import { createIngestor, parseEvents } from '../ingest/service.js';
import { HashEmbedder } from './embed.js';
import { createSearchKnowledge } from './search.js';
import { MemoryKnowledgeStore } from './store/memory.js';

const [question = 'article 17', identity = 'visiteur'] = process.argv.slice(2);
const users = {
  visiteur: { id: 'visiteur', email: 'visiteur@externe.example', domain: 'externe.example' },
  lea: { id: 'lea', email: 'lea@helios.example', domain: 'helios.example' },
};
if (identity !== 'visiteur' && identity !== 'lea') throw new Error('Choisis visiteur ou lea.');

const raw = JSON.parse(await readFile(new URL('../../fixtures/rag-documents.json', import.meta.url), 'utf8')) as unknown;
const batch = ingestBatch.parse(raw);

const store = new MemoryKnowledgeStore();
const embedder = new HashEmbedder(384);
await createIngestor(store, embedder)(parseEvents(batch.events), batch.deleted);
const [best] = await createSearchKnowledge(store, embedder)({ query: question, user: users[identity] });
if (!best) console.log('Aucun passage correspondant dans les documents accessibles.');
else {
  console.log(best.excerpt);
  if (best.url) console.log(`\nSource : ${best.url}`);
}
