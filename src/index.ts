import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { runMigrations } from './db/migrate.js';
import { coreEnv } from './env.js';
import { createIngestor } from './ingest/service.js';
import { E5Embedder } from './rag/embed.js';
import { createSearchKnowledge, setSearchKnowledge } from './rag/search.js';
import { MemoryKnowledgeStore } from './rag/store/memory.js';
import { PostgresKnowledgeStore } from './rag/store/postgres.js';

const env = coreEnv.parse(process.env);
if (env.STORE === 'postgres') await runMigrations(env.DATABASE_URL!);
const store = env.STORE === 'postgres' ? new PostgresKnowledgeStore(env.DATABASE_URL!) : new MemoryKnowledgeStore();
const embedder = new E5Embedder(env.EMBEDDING_MODEL, env.EMBEDDING_DIM, { cacheDir: env.MODELS_DIR, offline: env.EMBEDDING_OFFLINE });
// Chargé au démarrage : la première question ne paie pas les ~2 s de chargement du modèle.
embedder.warmup().then(
  () => console.info(`embeddings ready (${env.EMBEDDING_MODEL})`),
  (error) => console.error('embedding model failed to load (run `npm run models:download`)', error),
);
setSearchKnowledge(createSearchKnowledge(store, embedder));

let draining = false;
const app = createApp({ internalToken: env.INTERNAL_TOKEN, store, ingest: createIngestor(store, embedder), isDraining: () => draining });
const server = serve({ fetch: app.fetch, hostname: '0.0.0.0', port: env.PORT });
console.info(`core-service listening on :${env.PORT} (store=${env.STORE})`);

function shutdown() {
  if (draining) return;
  draining = true;
  const deadline = setTimeout(() => process.exit(1), 15_000).unref();
  server.close(async (error) => {
    try {
      await store.close();
      if (error) process.exitCode = 1;
    } catch {
      process.exitCode = 1;
    } finally {
      clearTimeout(deadline);
    }
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
