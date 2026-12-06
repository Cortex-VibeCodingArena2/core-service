import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { agentRoutes, type AgentDeps } from './agent/routes.js';
import { onDocumentsChanged as defaultOnChanged } from './cache/answers.js';
import { orgImportSchema, validateOrgImport } from './governance/org.js';
import { createGovernanceQueue, type GovernanceQueue } from './governance/queue.js';
import { governanceRoutes } from './governance/routes.js';
import { withRecipients } from './governance/routing.js';
import { lookupProcesses } from './governance/processes.js';
import { evaluateIngestedEvents } from './governance/service.js';
import type { GovernanceStore } from './governance/types.js';
import { type CanonicalEvent, documentKey, ingestBatch } from './ingest/contract.js';
import { type Ingestor, InvalidBatch, parseEvents } from './ingest/service.js';
import type { KnowledgeStore } from './rag/types.js';

export { createGovernanceQueue, type GovernanceQueue };

const internalAlertBatch = z.object({
  alerts: z.array(z.object({
    sourceTool: z.string().min(1).max(64),
    sourceLabel: z.string().min(1).max(300),
    title: z.string().min(1).max(240),
    shortContext: z.string().min(1).max(400),
    legalReference: z.string().min(1).max(200),
    rawExcerpt: z.string().max(1_000),
    relatedPerson: z.string().min(1).max(200).optional(),
    severity: z.enum(['critical', 'warning']).default('critical'),
  })).min(1).max(100),
});

interface Deps {
  internalToken: string;
  store?: KnowledgeStore;
  ingest?: Ingestor;
  onDocumentsChanged?: (keys: string[]) => Promise<void>;
  agent?: AgentDeps;
  governance?: GovernanceStore;
  governanceQueue?: GovernanceQueue;
  isDraining?: () => boolean;
}

export type CoreApp = Hono & { governanceQueue: GovernanceQueue };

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
  governance,
  governanceQueue = createGovernanceQueue(),
  isDraining = () => false,
}: Deps): CoreApp {
  const app: CoreApp = Object.assign(new Hono(), { governanceQueue });

  const secure = secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    referrerPolicy: 'no-referrer',
  });
  // /demo pose sa propre CSP pour ses ressources locales ; les autres routes gardent la CSP stricte.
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
        if (governance && result.changedKeys.length > 0) {
          const changedSet = new Set(result.changedKeys);
          const changedByKey = new Map<string, CanonicalEvent>();
          for (const e of events) {
            const key = documentKey(e);
            if (!changedSet.has(key)) continue;
            const prev = changedByKey.get(key);
            if (!prev || new Date(e.timestamp).getTime() >= new Date(prev.timestamp).getTime()) {
              changedByKey.set(key, e);
            }
          }
          const changedEvents = [...changedByKey.values()];
          if (changedEvents.length > 0) {
            governanceQueue.enqueue(() =>
              evaluateIngestedEvents({
                events: changedEvents,
                governance,
                knowledgeStore: store,
                llm: agent?.llm,
              }),
            );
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

  if (governance) {
    app.get('/internal/governance/queue', (c) => c.json({ pending: governanceQueue.pending }));

    app.post('/internal/alerts', bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => c.json({ error: 'request_too_large' }, 413),
    }), async (c) => {
      const parsed = internalAlertBatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
      const nowIso = new Date().toISOString();
      const [org, allProcesses] = await Promise.all([
        governance.listOrgMembers(),
        governance.listProcesses(),
      ]);
      for (const item of parsed.data.alerts) {
        const sourceTool = item.sourceTool === 'gmail' || item.sourceTool === 'google_drive'
          ? item.sourceTool
          : 'internal';
        const sourceKey = createHash('sha256').update(JSON.stringify([item.sourceTool, item.sourceLabel])).digest('hex');
        await governance.upsertAlert(
          withRecipients(
            {
              id: `alert-legal-${sourceKey}`,
              kind: 'legal_risk',
              severity: item.severity,
              status: 'open',
              title: item.title,
              shortContext: item.shortContext,
              sourceLabel: item.sourceLabel,
              sourceTool,
              createdAt: nowIso,
              relatedPerson: item.relatedPerson,
              legalReference: item.legalReference,
              rawExcerpt: item.rawExcerpt,
              targetRoles: ['direction', 'hr_dpo'],
            },
            org,
            allProcesses,
          ),
          { preserveExisting: true },
        );
      }
      return c.json({ accepted: parsed.data.alerts.length }, 201);
    });

    app.put('/internal/org', bodyLimit({
      maxSize: 1024 * 1024,
      onError: (c) => c.json({ error: 'request_too_large' }, 413),
    }), async (c) => {
      const parsed = orgImportSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const reason = issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'invalid_body';
        return c.json({ error: 'invalid_org', reason }, 400);
      }
      const existing = await governance.listOrgMembers();
      const validation = validateOrgImport(parsed.data.members, existing, parsed.data.mode);
      if (!validation.ok) {
        return c.json({ error: 'invalid_org', reason: validation.reason }, 400);
      }
      await governance.replaceOrgMembers(validation.members);
      return c.json({ count: validation.members.length });
    });
  }

  // Partie agent : POST /chat, GET /insights/costs, GET /demo (hors prod).
  if (agent) {
    const processes = agent.processes ?? (governance ? (query: string) => lookupProcesses(governance, query) : undefined);
    app.route('/', agentRoutes({ ...agent, ...(processes ? { processes } : {}) }));
  }

  // Gouvernance : /processes* et /alerts* filtrés par rôle.
  if (governance) {
    app.route('/', governanceRoutes({ governance, llm: agent?.llm }));
  }

  app.onError((error, c) => {
    console.error('Core request failed:', error instanceof Error ? error.message : 'unknown error');
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}
