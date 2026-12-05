import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { isRagDbReady } from './db/index.js';
import { createIngestHandler } from './ingest/handler.js';
import { getRagRuntime } from './rag/runtime.js';

const { close, db, embedder, env } = await getRagRuntime();

let draining = false;
const app = createApp({
  internalToken: env.INTERNAL_TOKEN,
  isDraining: () => draining,
  isReady: () => isRagDbReady(db),
  ingest: createIngestHandler(db, embedder),
});
const server = serve({ fetch: app.fetch, hostname: '0.0.0.0', port: env.PORT });
console.info(`core-service listening on :${env.PORT}`);

function shutdown() {
  if (draining) return;
  draining = true;
  const deadline = setTimeout(() => process.exit(1), 15_000).unref();
  server.close((error) => {
    if (error) process.exitCode = 1;
    close().catch(() => { process.exitCode = 1; }).finally(() => clearTimeout(deadline));
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
