import { serve } from '@hono/node-server';
import { resolveSearchKnowledge } from './agent/rag.js';
import { createLlm, resolveProvider } from './agent/llm.js';
import { createApp } from './app.js';
import { configureAnswerCache } from './cache/answers.js';
import { configurePrices } from './cache/stats.js';
import { coreEnv } from './env.js';

const env = coreEnv.parse(process.env);
configurePrices({ inputPerMTok: env.LLM_PRICE_INPUT_PER_MTOK, outputPerMTok: env.LLM_PRICE_OUTPUT_PER_MTOK, cachedRatio: env.LLM_PRICE_CACHED_RATIO });
configureAnswerCache({ ttlSeconds: env.ANSWER_CACHE_TTL_SECONDS });

let draining = false;
const app = createApp({
  internalToken: env.INTERNAL_TOKEN,
  isDraining: () => draining,
  agent: { llm: createLlm(env), search: await resolveSearchKnowledge(env.RAG_MODE) },
});
const server = serve({ fetch: app.fetch, hostname: '0.0.0.0', port: env.PORT });
console.info(`core-service listening on :${env.PORT} (LLM ${resolveProvider(env)} ${env.LLM_MODEL}, RAG ${env.RAG_MODE})`);

function shutdown() {
  if (draining) return;
  draining = true;
  const deadline = setTimeout(() => process.exit(1), 15_000).unref();
  server.close((error) => {
    if (error) process.exitCode = 1;
    clearTimeout(deadline);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
