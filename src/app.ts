import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { ingestBatch, type IngestBatch } from './ingest/contract.js';

interface Deps {
  internalToken: string;
  isDraining?: () => boolean;
  isReady?: () => Promise<boolean>;
  ingest?: (batch: IngestBatch) => Promise<{ accepted: number; unchanged: number; deleted: number }>;
}

function sameSecret(a: string | undefined, b: string) {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp({ internalToken, isDraining = () => false, isReady, ingest }: Deps) {
  const app = new Hono();

  app.use(secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    referrerPolicy: 'no-referrer',
  }));

  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.get('/readyz', async (c) => {
    if (isDraining() || (isReady && !(await isReady()))) return c.json({ status: 'not ready' }, 503);
    return c.json({ status: 'ready' });
  });

  // Routes internes (integration-service) : jamais exposées par la gateway.
  app.use('/internal/*', async (c, next) => {
    if (!sameSecret(c.req.header('x-internal-token'), internalToken)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  if (ingest) app.post('/internal/ingest', async (c) => {
    const payload: unknown = await c.req.json().catch(() => undefined);
    const parsed = ingestBatch.safeParse(payload);
    if (!parsed.success) {
      return c.json({
        error: 'invalid_batch',
        issues: parsed.error.issues.map(({ path, code }) => ({ path, code })),
      }, 400);
    }
    return c.json(await ingest(parsed.data));
  });

  app.onError((_error, c) => {
    console.error('Core request failed');
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}
