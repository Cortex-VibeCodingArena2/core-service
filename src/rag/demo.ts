import { mkdir } from 'node:fs/promises';
import { openRagDatabase } from '../db/rag.ts';
import { seedDemoDocuments } from '../ingest/seed.ts';
import { answerFromPassages } from './answer.ts';
import { createSearchKnowledge } from './search.ts';

const [question = 'article 17', identity = 'visiteur'] = process.argv.slice(2);
const users = {
  visiteur: { id: 'visiteur-demo', email: 'visiteur@externe.example', domain: 'externe.example' },
  lea: { id: 'lea-demo', email: 'lea@aurore.example', domain: 'aurore.example' },
};
if (identity !== 'visiteur' && identity !== 'lea') {
  throw new Error('Choisis une identité fictive : visiteur ou lea.');
}

await mkdir('data/rag-demo', { recursive: true });
const db = await openRagDatabase('data/rag-demo');
try {
  await seedDemoDocuments(db);
  const searchKnowledge = createSearchKnowledge(db);
  const passages = await searchKnowledge({ query: question, user: users[identity] });
  console.log(await answerFromPassages(question, passages, process.env.RAG_OLLAMA_MODEL?.trim()));
} finally {
  await db.close();
}
