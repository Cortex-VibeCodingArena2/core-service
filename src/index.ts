import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { coreEnv } from './env.js';

const env = coreEnv.parse(process.env);

let draining = false;
const app = createApp({ internalToken: env.INTERNAL_TOKEN, isDraining: () => draining });
const server = serve({ fetch: app.fetch, hostname: '0.0.0.0', port: env.PORT });
console.info(`core-service listening on :${env.PORT}`);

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
