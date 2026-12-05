import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { agentRoutes, type AgentDeps } from './agent/routes.js';
import { onDocumentsChanged as defaultOnChanged } from './cache/answers.js';
import { ingestBatch } from './ingest/contract.js';
import { type Ingestor, InvalidBatch, parseEvents } from './ingest/service.js';
import type { KnowledgeStore } from './rag/types.js';

interface Deps {
  internalToken: string;
  store?: KnowledgeStore;
  ingest?: Ingestor;
  onDocumentsChanged?: (keys: string[]) => Promise<void>;
  agent?: AgentDeps;
  isDraining?: () => boolean;
}

function sameSecret(a: string | undefined, b: string) {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp({
  internalToken,
  store,
  ingest,
  onDocumentsChanged = defaultOnChanged,
  agent,
  isDraining = () => false,
}: Deps) {
  const app = new Hono();

  const secure = secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    referrerPolicy: 'no-referrer',
  });
  // /demo pose sa propre CSP (script inline) ; toutes les autres routes gardent la CSP stricte.
  app.use((c, next) => (c.req.path === '/demo' ? next() : secure(c, next)));

  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.get('/readyz', async (c) => {
    if (!isDraining()) {
      try {
        if (store) await store.ping();
        return c.json({ status: 'ready' });
      } catch {
        // PostgreSQL peut être brièvement indisponible au démarrage.
      }
    }
    return c.json({ status: 'not ready' }, 503);
  });

  // Routes internes (integration-service) : jamais exposées par la gateway.
  app.use('/internal/*', async (c, next) => {
    if (!sameSecret(c.req.header('x-internal-token'), internalToken)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  if (ingest) {
    app.post('/internal/ingest', bodyLimit({
      // 200 événements de 8 000 caractères, plus les articles de loi non tronqués.
      maxSize: 8 * 1024 * 1024,
      onError: (c) => c.json({ error: 'request_too_large' }, 413),
    }), async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: 'invalid_json' }, 400);
      }
      const batch = ingestBatch.safeParse(body);
      if (!batch.success) {
        return c.json({
          error: 'invalid_batch',
          issues: batch.error.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`),
        }, 400);
      }
      try {
        const events = parseEvents(batch.data.events);
        const result = await ingest(events, batch.data.deleted);
        if (result.changedKeys.length) {
          try {
            await onDocumentsChanged(result.changedKeys);
          } catch (error) {
            console.error('onDocumentsChanged failed', error);
          }
        }
        return c.json({ accepted: result.accepted, unchanged: result.unchanged, deleted: result.deleted });
      } catch (error) {
        if (error instanceof InvalidBatch) return c.json({ error: 'invalid_events', invalid: error.invalid }, 400);
        throw error;
      }
    });
  }

  if (store) {
    app.get('/internal/rag/stats', async (c) => c.json(await store.stats()));
  }

  // Partie agent : POST /chat, GET /insights/costs, GET /demo (hors prod).
  if (agent) app.route('/', agentRoutes(agent));

  app.onError((error, c) => {
    console.error('Core request failed:', error instanceof Error ? error.message : 'unknown error');
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}
