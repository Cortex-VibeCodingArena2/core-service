import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';

interface Deps {
  internalToken: string;
  isDraining?: () => boolean;
}

function sameSecret(a: string | undefined, b: string) {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp({ internalToken, isDraining = () => false }: Deps) {
  const app = new Hono();

  app.use(secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    referrerPolicy: 'no-referrer',
  }));

  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.get('/readyz', (c) => (isDraining() ? c.json({ status: 'not ready' }, 503) : c.json({ status: 'ready' })));

  // Routes internes (integration-service) : jamais exposées par la gateway.
  app.use('/internal/*', async (c, next) => {
    if (!sameSecret(c.req.header('x-internal-token'), internalToken)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  app.onError((error, c) => {
    console.error(error);
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}
