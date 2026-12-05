import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { agentRoutes, type AgentDeps } from './agent/routes.js';

interface Deps {
  internalToken: string;
  isDraining?: () => boolean;
  /** Partie agent (POST /chat, GET /insights/costs). Absente dans les tests du squelette. */
  agent?: AgentDeps;
}

function sameSecret(a: string | undefined, b: string) {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp({ internalToken, isDraining = () => false, agent }: Deps) {
  const app = new Hono();

  const secure = secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    referrerPolicy: 'no-referrer',
  });
  // /demo pose sa propre CSP (script inline) ; toutes les autres routes gardent la CSP stricte.
  app.use((c, next) => (c.req.path === '/demo' ? next() : secure(c, next)));

  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  // TODO (RAG) : tester PostgreSQL ici quand src/db/ existera.
  app.get('/readyz', (c) => (isDraining() ? c.json({ status: 'not ready' }, 503) : c.json({ status: 'ready' })));

  // Routes internes (integration-service) : jamais exposées par la gateway.
  app.use('/internal/*', async (c, next) => {
    if (!sameSecret(c.req.header('x-internal-token'), internalToken)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });
  // Partie RAG : monter ici POST /internal/ingest.

  // Partie agent : POST /chat, GET /insights/costs.
  if (agent) app.route('/', agentRoutes(agent));

  app.onError((_error, c) => {
    console.error('Core request failed');
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}
