import { readFile } from 'node:fs/promises';
import { ingestBatch } from '../ingest/contract.js';
import { createIngestor, parseEvents } from '../ingest/service.js';
import { HashEmbedder } from './embed.js';
import { createSearchKnowledge } from './search.js';
import { MemoryKnowledgeStore } from './store/memory.js';

const [question = 'article 33 RGPD', identity = 'thomas'] = process.argv.slice(2);
const users = {
  thomas: { id: 'thomas', email: 'thomas@cortex-demo.fr', domain: 'cortex-demo.fr', role: 'tech' },
  claire: { id: 'claire', email: 'claire@cortex-demo.fr', domain: 'cortex-demo.fr', role: 'finance' },
  visiteur: { id: 'visiteur', email: 'visiteur@externe.example', domain: 'externe.example', role: 'externe' },
};
if (!(identity in users)) throw new Error('Choisis thomas, claire ou visiteur.');
const user = users[identity as keyof typeof users];

const raw = JSON.parse(await readFile(new URL('../../fixtures/rag-documents.json', import.meta.url), 'utf8')) as unknown;
const batch = ingestBatch.parse(raw);

const store = new MemoryKnowledgeStore();
const embedder = new HashEmbedder(384);
await createIngestor(store, embedder)(parseEvents(batch.events), batch.deleted);
const [best] = await createSearchKnowledge(store, embedder)({ query: question, user });
if (!best) console.log('Aucun passage correspondant dans les documents accessibles.');
else {
  console.log(best.excerpt);
  if (best.url) console.log(`\nSource : ${best.url}`);
}
