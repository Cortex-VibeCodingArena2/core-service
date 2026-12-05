import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { resolveProfile } from '../agent/profiles.js';
import type { LlmClient } from '../agent/types.js';
import { processRoutes } from './process-routes.js';
import { canViewAlert, canViewOrg, summarizeAlertWithAi } from './service.js';
import type { AlertRecord, GovernanceStore } from './types.js';

const USER_ID = /^[A-Za-z0-9._@-]{1,128}$/;

function identityOf(c: { req: { header: (name: string) => string | undefined } }) {
  const userId = c.req.header('x-user-id');
  if (!userId || !USER_ID.test(userId)) return null;
  return resolveProfile(userId, c.req.header('x-user-email'), c.req.header('x-user-role'));
}

const alertPatchSchema = z.object({
  status: z.enum(['open', 'resolved']).optional(),
  read: z.boolean().optional(),
}).refine((data) => data.status !== undefined || data.read !== undefined, {
  message: 'status or read is required',
});

function withReadState(alert: AlertRecord, userId: string) {
  return { ...alert, read: alert.readBy.includes(userId) };
}

export interface GovernanceRouteDeps {
  governance: GovernanceStore;
  llm?: LlmClient;
}

export function governanceRoutes({ governance, llm }: GovernanceRouteDeps) {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) });

  // --- Processus (réservés aux dirigeants et managers) ---
  app.route('/', processRoutes({ governance, llm }));

  // --- Organigramme (direction et managers uniquement) ---

  app.get('/org', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const members = await governance.listOrgMembers();
    if (!canViewOrg(profile, members)) return c.json({ error: 'forbidden', reason: 'org_manager_only' }, 403);
    return c.json({ members });
  });

  // --- Alertes (strictement filtrées par destinataire / rôle côté serveur) ---

  app.get('/alerts', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const all = await governance.listAlerts();
    return c.json({
      alerts: all
        .filter((a) => canViewAlert(profile, a))
        .map((a) => withReadState(a, profile.id)),
    });
  });

  app.post('/alerts/:id/summarize', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const alert = await governance.getAlert(c.req.param('id'));
    if (!alert) return c.json({ error: 'not_found' }, 404);
    if (!canViewAlert(profile, alert)) return c.json({ error: 'forbidden' }, 403);

    if (alert.aiSummary) {
      return c.json({ alert: withReadState(alert, profile.id), aiSummary: alert.aiSummary });
    }

    const aiSummary = await summarizeAlertWithAi({ alert, llm });
    const updated = await governance.upsertAlert({ ...alert, aiSummary });
    return c.json({ alert: withReadState(updated, profile.id), aiSummary });
  });

  app.patch('/alerts/:id', limit, async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const alert = await governance.getAlert(c.req.param('id'));
    if (!alert) return c.json({ error: 'not_found' }, 404);
    if (!canViewAlert(profile, alert)) return c.json({ error: 'forbidden' }, 403);

    const parsed = alertPatchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    let readBy = alert.readBy;
    if (parsed.data.read === true) {
      readBy = alert.readBy.includes(profile.id) ? alert.readBy : [...alert.readBy, profile.id];
    } else if (parsed.data.read === false) {
      readBy = alert.readBy.filter((id) => id !== profile.id);
    }

    const updated = await governance.upsertAlert({
      ...alert,
      status: parsed.data.status ?? alert.status,
      readBy,
    });
    return c.json({ alert: withReadState(updated, profile.id) });
  });

  return app;
}
