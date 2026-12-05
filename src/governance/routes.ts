import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { resolveProfile } from '../agent/profiles.js';
import type { LlmClient, SearchKnowledge } from '../agent/types.js';
import {
  effectiveRules,
  processAncestors,
  withProcessHierarchy,
  wouldCreateCycle,
  type EffectiveProcessRule,
} from './hierarchy.js';
import {
  canManageProcesses,
  canModifyProcess,
  canViewAlert,
  canViewOrg,
  draftProcessFromContext,
  getManagerDepartment,
  isDirectionRole,
  isInDepartmentScope,
  summarizeAlertWithAi,
  targetRolesForDepartment,
  visibleProcessesForUser,
} from './service.js';
import type { AlertRecord, GovernanceStore, ProcessRecord } from './types.js';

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
  parentId: z.string().trim().max(120).nullable().optional(),
});

const ruleSchema = z.object({
  id: z.string().min(1).max(80),
  text: z.string().trim().min(1).max(500),
  severity: z.enum(['critical', 'warning']),
});

const processWriteSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  parentId: z.string().trim().max(120).nullable().optional(),
  title: z.string().trim().min(2).max(200),
  department: z.string().trim().min(1).max(100).optional(),
  summary: z.string().trim().max(2_000).default(''),
  trigger: z.string().trim().max(300).nullable().optional(),
  sourceKind: z.enum(['google', 'microsoft', 'report']).default('google'),
  sourceLabel: z.string().trim().max(300).default('Édition manuelle'),
  steps: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  rules: z.array(ruleSchema).min(1).max(20),
  status: z.enum(['draft', 'validated']).optional(),
});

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
  search?: SearchKnowledge;
}

export function governanceRoutes({ governance, llm, search }: GovernanceRouteDeps) {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) });

  // --- Processus (réservés aux dirigeants et managers) ---

  app.get('/processes', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const org = await governance.listOrgMembers();
    if (!canManageProcesses(profile, org)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const all = await governance.listProcesses();
    const visible = visibleProcessesForUser(profile, org, all);
    return c.json({ processes: visible.map((p) => withProcessHierarchy(p, all)) });
  });

  app.post('/processes/draft', limit, async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const org = await governance.listOrgMembers();
    if (!canManageProcesses(profile, org)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const parsed = draftSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const isDirection = isDirectionRole(profile.role);
    const scope = getManagerDepartment(profile, org);
    const parentId = parsed.data.parentId && parsed.data.parentId.length > 0 ? parsed.data.parentId : undefined;
    if (!isDirection && !parentId) return c.json({ error: 'parent_required' }, 400);

    const all = await governance.listProcesses();
    let parent: ProcessRecord | undefined;
    let parentRules: EffectiveProcessRule[] | undefined;
    if (parentId) {
      parent = all.find((p) => p.id === parentId);
      if (!parent) return c.json({ error: 'unknown_parent' }, 400);
      if (!isDirection) {
        const visible = visibleProcessesForUser(profile, org, all);
        if (!visible.some((p) => p.id === parent!.id)) return c.json({ error: 'forbidden' }, 403);
      }
      parentRules = effectiveRules(parent, all);
    }

    const draft = await draftProcessFromContext({
      topic: parsed.data.topic,
      sourceKind: parsed.data.sourceKind,
      reportText: parsed.data.reportText,
      reportName: parsed.data.reportName,
      owner: profile.name,
      llm,
      search,
      user: { id: profile.id, email: profile.email, domain: profile.domain, role: profile.role },
      parentId,
      parentTitle: parent?.title,
      parentRules,
      forcedDepartment: isDirection ? undefined : scope,
    });
    await governance.upsertProcess(draft);
    const allAfter = await governance.listProcesses();
    return c.json({ process: withProcessHierarchy(draft, allAfter) }, 201);
  });

  app.post('/processes', limit, async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const org = await governance.listOrgMembers();
    if (!canManageProcesses(profile, org)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const parsed = processWriteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const isDirection = isDirectionRole(profile.role);
    const scope = getManagerDepartment(profile, org);
    const parentId = parsed.data.parentId && parsed.data.parentId.length > 0 ? parsed.data.parentId : undefined;
    if (!isDirection && !parentId) return c.json({ error: 'parent_required' }, 400);

    const department = isDirection ? parsed.data.department : scope;
    if (!department) return c.json({ error: 'invalid_body' }, 400);

    const all = await governance.listProcesses();
    const recordId = parsed.data.id ?? `proc-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const existingById = all.find((p) => p.id === recordId);
    if (existingById && !canModifyProcess(profile, org, existingById)) {
      return c.json({ error: 'forbidden' }, 403);
    }

    const nextStatus = parsed.data.status ?? 'draft';
    if (parentId) {
      if (parentId === recordId) return c.json({ error: 'cycle' }, 400);
      const parent = all.find((p) => p.id === parentId);
      if (!parent) return c.json({ error: 'unknown_parent' }, 400);
      if (wouldCreateCycle(recordId, parentId, all)) return c.json({ error: 'cycle' }, 400);
      if (!isDirection) {
        const visible = visibleProcessesForUser(profile, org, all);
        if (!visible.some((p) => p.id === parent.id)) return c.json({ error: 'forbidden' }, 403);
      }
      if (
        nextStatus === 'validated' &&
        (parent.status !== 'validated' || processAncestors(parent, all).some((a) => a.status !== 'validated'))
      ) {
        return c.json({ error: 'parent_not_validated' }, 409);
      }
    }

    const trigger = parsed.data.trigger && parsed.data.trigger.length > 0 ? parsed.data.trigger : undefined;
    const now = new Date().toISOString();
    const record: ProcessRecord = {
      id: recordId,
      ...(parentId ? { parentId } : {}),
      title: parsed.data.title,
      department,
      summary: parsed.data.summary,
      ...(trigger ? { trigger } : {}),
      owner: profile.name,
      status: nextStatus,
      sourceKind: parsed.data.sourceKind,
      sourceLabel: parsed.data.sourceLabel,
      steps: parsed.data.steps,
      rules: parsed.data.rules,
      targetRoles: targetRolesForDepartment(department),
      updatedAt: now,
    };
    await governance.upsertProcess(record);
    const allAfter = await governance.listProcesses();
    return c.json({ process: withProcessHierarchy(record, allAfter) }, 201);
  });

  app.put('/processes/:id', limit, async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const org = await governance.listOrgMembers();
    if (!canManageProcesses(profile, org)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const existing = await governance.getProcess(c.req.param('id'));
    if (!existing) return c.json({ error: 'not_found' }, 404);
    if (!canModifyProcess(profile, org, existing)) return c.json({ error: 'forbidden' }, 403);

    const parsed = processWriteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const isDirection = isDirectionRole(profile.role);
    const scope = getManagerDepartment(profile, org);
    const hasParentField = parsed.data.parentId !== undefined;
    const nextParentId = hasParentField
      ? (parsed.data.parentId && parsed.data.parentId.length > 0 ? parsed.data.parentId : undefined)
      : existing.parentId;

    if (!isDirection && hasParentField && !nextParentId) {
      return c.json({ error: 'parent_required' }, 400);
    }

    const department = isDirection
      ? (parsed.data.department ?? existing.department)
      : (parsed.data.department && scope && isInDepartmentScope(scope, parsed.data.department)
        ? parsed.data.department
        : (scope ?? existing.department));

    const all = await governance.listProcesses();
    const nextStatus = parsed.data.status ?? existing.status;

    if (hasParentField && nextParentId) {
      if (nextParentId === existing.id) return c.json({ error: 'cycle' }, 400);
      const parent = all.find((p) => p.id === nextParentId);
      if (!parent) return c.json({ error: 'unknown_parent' }, 400);
      if (wouldCreateCycle(existing.id, nextParentId, all)) return c.json({ error: 'cycle' }, 400);
      if (!isDirection) {
        const visible = visibleProcessesForUser(profile, org, all);
        if (!visible.some((p) => p.id === parent.id)) return c.json({ error: 'forbidden' }, 403);
      }
    }

    if (nextStatus === 'validated' && nextParentId) {
      const parent = all.find((p) => p.id === nextParentId);
      if (
        parent &&
        (parent.status !== 'validated' || processAncestors(parent, all).some((a) => a.status !== 'validated'))
      ) {
        return c.json({ error: 'parent_not_validated' }, 409);
      }
    }

    const hasTriggerField = parsed.data.trigger !== undefined;
    const nextTrigger = hasTriggerField
      ? (parsed.data.trigger && parsed.data.trigger.length > 0 ? parsed.data.trigger : undefined)
      : existing.trigger;

    const { parentId: _prevParentId, trigger: _prevTrigger, ...restExisting } = existing;
    const updated: ProcessRecord = {
      ...restExisting,
      ...(nextParentId ? { parentId: nextParentId } : {}),
      ...(nextTrigger ? { trigger: nextTrigger } : {}),
      title: parsed.data.title,
      department,
      summary: parsed.data.summary,
      sourceKind: parsed.data.sourceKind,
      sourceLabel: parsed.data.sourceLabel,
      steps: parsed.data.steps,
      rules: parsed.data.rules,
      status: nextStatus,
      targetRoles: targetRolesForDepartment(department),
      updatedAt: new Date().toISOString(),
    };
    await governance.upsertProcess(updated);
    const allAfter = await governance.listProcesses();
    return c.json({ process: withProcessHierarchy(updated, allAfter) });
  });

  app.post('/processes/:id/validate', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const org = await governance.listOrgMembers();
    if (!canManageProcesses(profile, org)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const existing = await governance.getProcess(c.req.param('id'));
    if (!existing) return c.json({ error: 'not_found' }, 404);
    if (!canModifyProcess(profile, org, existing)) return c.json({ error: 'forbidden' }, 403);

    const all = await governance.listProcesses();
    if (processAncestors(existing, all).some((a) => a.status !== 'validated')) {
      return c.json({ error: 'parent_not_validated' }, 409);
    }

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
    const allAfter = await governance.listProcesses();
    return c.json({ process: withProcessHierarchy(validated, allAfter) });
  });

  app.delete('/processes/:id', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const org = await governance.listOrgMembers();
    if (!canManageProcesses(profile, org)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    const existing = await governance.getProcess(c.req.param('id'));
    if (!existing) return c.json({ error: 'not_found' }, 404);
    if (!canModifyProcess(profile, org, existing)) return c.json({ error: 'forbidden' }, 403);

    const all = await governance.listProcesses();
    if (all.some((p) => p.parentId === existing.id)) {
      return c.json({ error: 'has_children' }, 409);
    }

    await governance.deleteProcess(existing.id);
    return c.json({ deleted: true });
  });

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
