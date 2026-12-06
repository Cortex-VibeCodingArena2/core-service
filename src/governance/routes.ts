import { isDeepStrictEqual } from 'node:util';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { resolveProfile } from '../agent/profiles.js';
import type { LlmClient, SearchKnowledge } from '../agent/types.js';
import {
  canViewAlert,
  canViewProcess,
  cleanLegacyProcessDraft,
  draftProcessFromContext,
  isProcessManagerRole,
  summarizeAlertWithAi,
  targetRolesForDepartment,
} from './service.js';
import type { GovernanceStore, ProcessRecord } from './types.js';

const USER_ID = /^[A-Za-z0-9._@-]{1,128}$/;

function identityOf(c: { req: { header: (name: string) => string | undefined } }) {
  const userId = c.req.header('x-user-id');
  if (!userId || !USER_ID.test(userId)) return null;
  return resolveProfile(userId, c.req.header('x-user-email'), c.req.header('x-user-role'));
}

const draftSchema = z.object({
  topic: z.string().trim().min(2).max(200),
  sourceKind: z.enum(['google', 'microsoft', 'report']).default('google'),
  reportText: z.string().max(12_000).optional(),
  reportName: z.string().max(200).optional(),
});

const ruleSchema = z.object({
  id: z.string().min(1).max(80),
  text: z.string().trim().min(1).max(500),
  severity: z.enum(['critical', 'warning']),
});

const processWriteSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  title: z.string().trim().min(2).max(200),
  department: z.string().trim().min(1).max(100),
  summary: z.string().trim().max(2_000).optional(),
  sourceKind: z.enum(['google', 'microsoft', 'report']).default('google'),
  sourceLabel: z.string().trim().max(300).optional(),
  steps: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  rules: z.array(ruleSchema).min(1).max(20),
  status: z.enum(['draft', 'validated']).optional(),
});

const processUpdateSchema = processWriteSchema.omit({ id: true }).partial();
const processUpdateBody = z.record(z.string(), z.unknown());

const alertPatchSchema = z.object({
  status: z.enum(['open', 'resolved']),
});

export interface GovernanceRouteDeps {
  governance: GovernanceStore;
  llm?: LlmClient;
  search?: SearchKnowledge;
}

export function governanceRoutes({ governance, llm, search }: GovernanceRouteDeps) {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) });

  // --- Processus (réservés aux dirigeants et managers) ---

  app.get('/processes', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    if (!isProcessManagerRole(profile.role)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const all = await governance.listProcesses();
    return c.json({ processes: all.filter((p) => canViewProcess(profile.role, p)).map(cleanLegacyProcessDraft) });
  });

  app.post('/processes/draft', limit, async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    if (!isProcessManagerRole(profile.role)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const parsed = draftSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const draft = await draftProcessFromContext({
      ...parsed.data,
      owner: profile.name,
      llm,
      search,
      user: { id: profile.id, email: profile.email, domain: profile.domain, role: profile.role },
    });
    await governance.upsertProcess(draft);
    return c.json({ process: draft }, 201);
  });

  app.post('/processes', limit, async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    if (!isProcessManagerRole(profile.role)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const parsed = processWriteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const now = new Date().toISOString();
    const record: ProcessRecord = {
      id: parsed.data.id ?? `proc-${Date.now()}`,
      title: parsed.data.title,
      department: parsed.data.department,
      summary: parsed.data.summary ?? '',
      owner: profile.name,
      status: parsed.data.status ?? 'draft',
      sourceKind: parsed.data.sourceKind,
      sourceLabel: parsed.data.sourceLabel ?? 'Édition manuelle',
      steps: parsed.data.steps,
      rules: parsed.data.rules,
      targetRoles: targetRolesForDepartment(parsed.data.department),
      updatedAt: now,
    };
    await governance.upsertProcess(record);
    return c.json({ process: record }, 201);
  });

  app.put('/processes/:id', limit, async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    if (!isProcessManagerRole(profile.role)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const existing = await governance.getProcess(c.req.param('id'));
    if (!existing) return c.json({ error: 'not_found' }, 404);
    if (!canViewProcess(profile.role, existing)) return c.json({ error: 'forbidden' }, 403);

    const body = processUpdateBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);

    // Older drafts can already contain values larger than the editor permits.
    const baseline = cleanLegacyProcessDraft(existing);
    const edits = Object.entries(processUpdateSchema.shape).flatMap(([key]) => {
      if (!Object.hasOwn(body.data, key)) return [];
      const submitted = body.data[key];
      return isDeepStrictEqual(submitted, baseline[key as keyof ProcessRecord])
        ? []
        : [[key, submitted]];
    });
    const parsed = processUpdateSchema.safeParse(Object.fromEntries(edits));
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
      return c.json({ error: 'invalid_body', reason: `Champs à corriger : ${fields.join(', ')}.` }, 400);
    }

    const updated: ProcessRecord = {
      ...baseline,
      ...parsed.data,
      targetRoles: targetRolesForDepartment(parsed.data.department ?? baseline.department),
      updatedAt: new Date().toISOString(),
    };
    await governance.upsertProcess(updated);
    return c.json({ process: updated });
  });

  app.post('/processes/:id/validate', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    if (!isProcessManagerRole(profile.role)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const existing = await governance.getProcess(c.req.param('id'));
    if (!existing) return c.json({ error: 'not_found' }, 404);
    if (!canViewProcess(profile.role, existing)) return c.json({ error: 'forbidden' }, 403);

    const nowLabel = new Intl.DateTimeFormat('fr-FR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(new Date());

    const validated: ProcessRecord = {
      ...existing,
      status: 'validated',
      validatedAt: nowLabel,
      validatedBy: profile.name,
      updatedAt: new Date().toISOString(),
    };
    await governance.upsertProcess(validated);
    return c.json({ process: validated });
  });

  app.delete('/processes/:id', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    if (!isProcessManagerRole(profile.role)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const existing = await governance.getProcess(c.req.param('id'));
    if (!existing) return c.json({ error: 'not_found' }, 404);
    if (!canViewProcess(profile.role, existing)) return c.json({ error: 'forbidden' }, 403);

    await governance.deleteProcess(existing.id);
    return c.json({ deleted: true });
  });

  // --- Alertes (strictement filtrées par rôle côté serveur) ---

  app.get('/alerts', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const all = await governance.listAlerts();
    return c.json({ alerts: all.filter((a) => canViewAlert(profile.role, a)) });
  });

  app.post('/alerts/:id/summarize', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const alert = await governance.getAlert(c.req.param('id'));
    if (!alert) return c.json({ error: 'not_found' }, 404);
    if (!canViewAlert(profile.role, alert)) return c.json({ error: 'forbidden' }, 403);

    if (alert.aiSummary) {
      return c.json({ alert, aiSummary: alert.aiSummary });
    }

    const aiSummary = await summarizeAlertWithAi({ alert, llm });
    const updated = await governance.upsertAlert({ ...alert, aiSummary });
    return c.json({ alert: updated, aiSummary });
  });

  app.patch('/alerts/:id', limit, async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const alert = await governance.getAlert(c.req.param('id'));
    if (!alert) return c.json({ error: 'not_found' }, 404);
    if (!canViewAlert(profile.role, alert)) return c.json({ error: 'forbidden' }, 403);

    const parsed = alertPatchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const updated = await governance.upsertAlert({ ...alert, status: parsed.data.status });
    return c.json({ alert: updated });
  });

  return app;
}
