import { serve } from '@hono/node-server';
import { createChallenger, resolveChallengerProvider } from './agent/challenger.js';
import { createLlm, resolveProvider } from './agent/llm.js';
import { resolveSearchKnowledge } from './agent/rag.js';
import { createApp } from './app.js';
import { configureAnswerCache } from './cache/answers.js';
import { configurePrices } from './cache/stats.js';
import { runMigrations } from './db/migrate.js';
import { coreEnv } from './env.js';
import { MemoryGovernanceStore, PostgresGovernanceStore } from './governance/store.js';
import { createIngestor } from './ingest/service.js';
import { E5Embedder, HashEmbedder } from './rag/embed.js';
import { createSearchKnowledge, setSearchKnowledge } from './rag/search.js';
import { MemoryKnowledgeStore } from './rag/store/memory.js';
import { PostgresKnowledgeStore } from './rag/store/postgres.js';

const env = coreEnv.parse(process.env);
configurePrices({
  inputPerMTok: env.LLM_PRICE_INPUT_PER_MTOK,
  outputPerMTok: env.LLM_PRICE_OUTPUT_PER_MTOK,
  cachedRatio: env.LLM_PRICE_CACHED_RATIO,
});
configureAnswerCache({ ttlSeconds: env.ANSWER_CACHE_TTL_SECONDS });

if (env.STORE === 'postgres') await runMigrations(env.DATABASE_URL!);
const store = env.STORE === 'postgres' ? new PostgresKnowledgeStore(env.DATABASE_URL!) : new MemoryKnowledgeStore();
const governance = env.STORE === 'postgres' ? new PostgresGovernanceStore(env.DATABASE_URL!) : new MemoryGovernanceStore();
const embedder = env.EMBEDDING_PROVIDER === 'fake'
  ? new HashEmbedder(env.EMBEDDING_DIM)
  : new E5Embedder(env.EMBEDDING_MODEL, env.EMBEDDING_DIM, {
      cacheDir: env.MODELS_DIR,
      offline: env.EMBEDDING_OFFLINE,
    });
// Chargé au démarrage en mode réel : la première question ne paie pas les ~2 s de chargement du modèle.
if (env.RAG_MODE === 'real' && embedder instanceof E5Embedder) {
  embedder.warmup().then(
    () => console.info(`embeddings ready (${env.EMBEDDING_MODEL})`),
    (error) => console.error('embedding model failed to load (run `npm run models:download`)', error),
  );
}
setSearchKnowledge(createSearchKnowledge(store, embedder, env.EMBEDDING_MIN_SIMILARITY));

let draining = false;
const app = createApp({
  internalToken: env.INTERNAL_TOKEN,
  store,
  ingest: createIngestor(store, embedder),
  agent: {
    llm: createLlm(env),
    search: await resolveSearchKnowledge(env.RAG_MODE),
    challenger: createChallenger(env),
    store,
  },
  governance,
  isDraining: () => draining,
});
const server = serve({ fetch: app.fetch, hostname: '0.0.0.0', port: env.PORT });
console.info(`core-service listening on :${env.PORT} (store=${env.STORE}, LLM ${resolveProvider(env)} ${env.LLM_MODEL}, Challenger ${resolveChallengerProvider(env)}, RAG ${env.RAG_MODE})`);

function shutdown() {
  if (draining) return;
  draining = true;
  const deadline = setTimeout(() => process.exit(1), 15_000).unref();
  server.close(async (error) => {
    try {
      await store.close();
      await governance.close?.();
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
