import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { resolveProfile } from '../agent/profiles.js';
import type { LlmClient } from '../agent/types.js';
import { clearAnswerCache } from '../cache/answers.js';
import { MAX_DOCUMENT_BYTES, UnsupportedDocumentError, extractDocumentText } from './documents.js';
import { effectiveRules, processAncestors, withProcessHierarchy, wouldCreateCycle } from './hierarchy.js';
import {
  cleanLegacyProcessDraft,
  LlmUnavailableError,
  MAX_DOCUMENT_CHARS,
  detectProcessConflicts,
  draftProcessFromDocument,
  referenceProcesses,
  refineProcess,
} from './processes.js';
import {
  canManageProcesses,
  canModifyProcess,
  getManagerDepartment,
  isDirectionRole,
  isInDepartmentScope,
  targetRolesForDepartment,
  visibleProcessesForUser,
  type ProcessManagerIdentity,
} from './service.js';
import { EMPTY_SCOPE, type GovernanceStore, type OrgMember, type ProcessRecord, type ProcessSourceKind } from './types.js';

const USER_ID = /^[A-Za-z0-9._@-]{1,128}$/;
const ID = z.string().trim().min(1).max(120);

function identityOf(c: Context) {
  const userId = c.req.header('x-user-id');
  if (!userId || !USER_ID.test(userId)) return null;
  return resolveProfile(userId, c.req.header('x-user-email'), c.req.header('x-user-role'));
}

const ruleSchema = z.object({
  id: z.string().min(1).max(80),
  text: z.string().trim().min(1).max(500),
  severity: z.enum(['critical', 'warning']),
  signal: z.string().trim().max(300).optional(),
});

const scopeSchema = z.object({
  description: z.string().trim().max(500).default(''),
  keywords: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(12).default([]),
  sources: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,40}$/)).max(8).default([]),
});

const sourceKindSchema = z.enum(['google', 'microsoft', 'report', 'manual']);

const processWriteSchema = z.object({
  id: ID.optional(),
  parentId: ID.nullable().optional(),
  title: z.string().trim().min(2).max(200),
  department: z.string().trim().min(1).max(100).optional(),
  summary: z.string().trim().max(2_000).default(''),
  trigger: z.string().trim().max(300).nullable().optional(),
  sourceKind: sourceKindSchema.default('manual'),
  sourceLabel: z.string().trim().max(300).default('Édition manuelle'),
  sourceDocumentKey: z.string().trim().max(512).nullable().optional(),
  steps: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  rules: z.array(ruleSchema).max(20).default([]),
  appliesTo: scopeSchema.optional(),
  calls: z.array(ID).max(20).optional(),
});

const draftSchema = z.object({
  topic: z.string().trim().min(2).max(200).optional(),
  reportText: z.string().trim().min(20).max(MAX_DOCUMENT_CHARS * 4),
  reportName: z.string().trim().max(200).optional(),
  sourceKind: sourceKindSchema.default('report'),
  sourceDocumentKey: z.string().trim().max(512).optional(),
  parentId: ID.nullable().optional(),
});

const refineSchema = z.object({ instruction: z.string().trim().min(3).max(2_000) });
const rejectSchema = z.object({ reason: z.string().trim().max(500).optional() }).default({});

type Profile = NonNullable<ReturnType<typeof identityOf>>;
type Guarded = { profile: Profile; org: OrgMember[] };

/** Un processus compte comme validé s'il l'est, ou s'il a une version validée en cours de révision. */
const hasValidatedVersion = (p: ProcessRecord) => p.status === 'validated' || p.version > 0;

function cleanCalls(calls: readonly string[] | undefined, selfId: string, all: readonly ProcessRecord[]): string[] | 'unknown' {
  if (!calls) return [];
  const ids = new Set(all.map((p) => p.id));
  const unique = [...new Set(calls)].filter((id) => id !== selfId);
  return unique.every((id) => ids.has(id)) ? unique : 'unknown';
}

export function processRoutes({ governance, llm }: { governance: GovernanceStore; llm?: LlmClient }) {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) });
  const uploadLimit = bodyLimit({ maxSize: MAX_DOCUMENT_BYTES + 64 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) });

  /** Identité + droit de gérer les processus ; renvoie la réponse d'erreur sinon. */
  async function guard(c: Context): Promise<Guarded | Response> {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const org = await governance.listOrgMembers();
    if (!canManageProcesses(profile, org)) return c.json({ error: 'forbidden', reason: 'process_manager_only' }, 403);
    return { profile, org };
  }

  /** Processus existant et modifiable par l'utilisateur. */
  async function editable(c: Context, g: Guarded): Promise<ProcessRecord | Response> {
    const existing = await governance.getProcess(c.req.param('id') ?? '');
    if (!existing) return c.json({ error: 'not_found' }, 404);
    if (!canModifyProcess(g.profile, g.org, existing)) return c.json({ error: 'forbidden' }, 403);
    return ensureSnapshot(existing);
  }

  /**
   * Un processus validé avant l'arrivée des versions (données de démo, base existante) n'a pas de copie figée :
   * on la crée avant toute modification, sinon une révision lui ferait perdre sa référence.
   */
  async function ensureSnapshot(proc: ProcessRecord): Promise<ProcessRecord> {
    if (proc.status !== 'validated' || (await governance.listProcessVersions(proc.id)).length > 0) return proc;
    const versioned: ProcessRecord = { ...proc, version: Math.max(proc.version, 1) };
    await governance.saveProcessVersion({
      processId: proc.id,
      version: versioned.version,
      snapshot: versioned,
      validatedAt: proc.validatedAt && !Number.isNaN(Date.parse(proc.validatedAt)) ? proc.validatedAt : proc.updatedAt,
      validatedBy: proc.validatedBy ?? proc.owner,
    });
    if (versioned.version !== proc.version) await governance.upsertProcess(versioned);
    return versioned;
  }

  async function references(all: readonly ProcessRecord[]) {
    return referenceProcesses(all, await governance.latestProcessVersions());
  }

  async function respond(c: Context, process: ProcessRecord, extra: Record<string, unknown> = {}, status: 200 | 201 = 200) {
    const all = await governance.listProcesses();
    return c.json({ process: withProcessHierarchy(cleanLegacyProcessDraft(process), all), ...extra }, status);
  }

  /** Parent choisi pour un brouillon : existant, visible par l'utilisateur ; ses règles effectives sont transmises au modèle. */
  async function resolveParent(c: Context, g: Guarded, parentId: string | undefined, all: readonly ProcessRecord[]) {
    const isDirection = isDirectionRole(g.profile.role);
    if (!isDirection && !parentId) return c.json({ error: 'parent_required' }, 400);
    if (!parentId) return { parent: undefined };
    const parent = all.find((p) => p.id === parentId);
    if (!parent) return c.json({ error: 'unknown_parent' }, 400);
    if (!isDirection && !visibleProcessesForUser(g.profile, g.org, all).some((p) => p.id === parent.id)) {
      return c.json({ error: 'forbidden' }, 403);
    }
    return { parent };
  }

  async function createDraft(
    c: Context,
    g: Guarded,
    input: { text: string; name?: string; topic?: string; sourceKind: ProcessSourceKind; sourceDocumentKey?: string; parentId?: string },
  ) {
    const all = await governance.listProcesses();
    const resolved = await resolveParent(c, g, input.parentId, all);
    if (resolved instanceof Response) return resolved;
    const refs = await references(all);
    const draft = await draftProcessFromDocument({
      documentText: input.text,
      documentName: input.name,
      topic: input.topic,
      sourceKind: input.sourceKind,
      sourceDocumentKey: input.sourceDocumentKey,
      owner: g.profile.name,
      llm,
      parentId: resolved.parent?.id,
      parentTitle: resolved.parent?.title,
      parentRules: resolved.parent ? effectiveRules(resolved.parent, all) : undefined,
      forcedDepartment: isDirectionRole(g.profile.role) ? undefined : getManagerDepartment(g.profile as ProcessManagerIdentity, g.org),
      catalog: refs,
      departmentRoles: targetRolesForDepartment,
    });
    await governance.upsertProcess(draft);
    const conflicts = await detectProcessConflicts({ process: draft, references: refs, llm });
    return respond(c, draft, { conflicts }, 201);
  }

  // --- Lecture ---

  app.get('/processes', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const all = await governance.listProcesses();
    return c.json({ processes: visibleProcessesForUser(g.profile, g.org, all).map((p) => withProcessHierarchy(cleanLegacyProcessDraft(p), all)) });
  });

  app.get('/processes/:id/versions', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const all = await governance.listProcesses();
    const proc = all.find((p) => p.id === c.req.param('id'));
    if (!proc || !visibleProcessesForUser(g.profile, g.org, all).some((p) => p.id === proc.id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json({ versions: await governance.listProcessVersions(proc.id) });
  });

  app.get('/processes/:id/conflicts', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const all = await governance.listProcesses();
    const proc = all.find((p) => p.id === c.req.param('id'));
    if (!proc || !visibleProcessesForUser(g.profile, g.org, all).some((p) => p.id === proc.id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json({ conflicts: await detectProcessConflicts({ process: proc, references: await references(all), llm }) });
  });

  // --- Brouillons à partir d'un document ---

  app.post('/processes/draft', limit, async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const parsed = draftSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    const d = parsed.data;
    return createDraft(c, g, {
      text: d.reportText,
      name: d.reportName,
      topic: d.topic,
      sourceKind: d.sourceKind,
      sourceDocumentKey: d.sourceDocumentKey,
      parentId: d.parentId ?? undefined,
    });
  });

  app.post('/processes/draft/upload', uploadLimit, async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const body = await c.req.parseBody().catch(() => null);
    const file = body?.['file'];
    if (!body || !(file instanceof File)) return c.json({ error: 'invalid_body', reason: 'file_required' }, 400);
    const field = (name: string) => (typeof body[name] === 'string' ? (body[name] as string).trim() : '');
    const topic = field('topic');
    const parentId = field('parentId');
    if (topic && (topic.length < 2 || topic.length > 200)) return c.json({ error: 'invalid_body' }, 400);
    if (parentId.length > 120) return c.json({ error: 'invalid_body' }, 400);

    let extracted: { text: string };
    try {
      extracted = await extractDocumentText({ filename: file.name, mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
    } catch (err) {
      if (err instanceof UnsupportedDocumentError) return c.json({ error: 'unsupported_document', reason: err.message }, 415);
      throw err;
    }
    return createDraft(c, g, {
      text: extracted.text,
      name: file.name.slice(0, 200),
      ...(topic ? { topic } : {}),
      sourceKind: 'report',
      ...(parentId ? { parentId } : {}),
    });
  });

  // --- Saisie et édition manuelles ---

  app.post('/processes', limit, async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const parsed = processWriteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    const d = parsed.data;

    const isDirection = isDirectionRole(g.profile.role);
    const parentId = d.parentId || undefined;
    if (!isDirection && !parentId) return c.json({ error: 'parent_required' }, 400);
    const department = isDirection ? d.department : getManagerDepartment(g.profile as ProcessManagerIdentity, g.org);
    if (!department) return c.json({ error: 'invalid_body' }, 400);

    const all = await governance.listProcesses();
    const id = d.id ?? `proc-${Date.now()}-${randomUUID().slice(0, 8)}`;
    if (all.some((p) => p.id === id)) return c.json({ error: 'already_exists' }, 409);
    if (parentId) {
      const resolved = await resolveParent(c, g, parentId, all);
      if (resolved instanceof Response) return resolved;
    }
    const calls = cleanCalls(d.calls, id, all);
    if (calls === 'unknown') return c.json({ error: 'unknown_called_process' }, 400);

    const record: ProcessRecord = {
      id,
      ...(parentId ? { parentId } : {}),
      title: d.title,
      department,
      summary: d.summary,
      ...(d.trigger ? { trigger: d.trigger } : {}),
      owner: g.profile.name,
      status: 'draft',
      version: 0,
      sourceKind: d.sourceKind,
      sourceLabel: d.sourceLabel,
      ...(d.sourceDocumentKey ? { sourceDocumentKey: d.sourceDocumentKey } : {}),
      steps: d.steps,
      rules: d.rules,
      appliesTo: d.appliesTo ?? { ...EMPTY_SCOPE },
      calls,
      targetRoles: targetRolesForDepartment(department),
      updatedAt: new Date().toISOString(),
    };
    await governance.upsertProcess(record);
    const conflicts = await detectProcessConflicts({ process: record, references: await references(all), llm });
    return respond(c, record, { conflicts }, 201);
  });

  /** Toute modification repasse le processus en « proposé » ; sa dernière version validée reste la référence. */
  app.put('/processes/:id', limit, async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const existing = await editable(c, g);
    if (existing instanceof Response) return existing;
    // A previously generated draft may predate the current editor limits.
    const parsed = processWriteSchema.extend({
      steps: z.array(z.string().trim().min(1).max(Math.max(500, ...existing.steps.map((step) => step.length))))
        .min(1).max(Math.max(20, existing.steps.length)),
      rules: z.array(ruleSchema.extend({
        text: z.string().trim().min(1).max(Math.max(500, ...existing.rules.map((rule) => rule.text.length))),
      })).max(Math.max(20, existing.rules.length)).default([]),
      sourceLabel: z.string().trim().max(Math.max(300, existing.sourceLabel.length)).default('Édition manuelle'),
    }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')).filter(Boolean))];
      return c.json({ error: 'invalid_body', ...(fields.length ? { reason: `Champs à corriger : ${fields.join(', ')}.` } : {}) }, 400);
    }
    const d = parsed.data;

    const isDirection = isDirectionRole(g.profile.role);
    const scope = getManagerDepartment(g.profile as ProcessManagerIdentity, g.org);
    const nextParentId = d.parentId !== undefined ? d.parentId || undefined : existing.parentId;
    if (!isDirection && d.parentId !== undefined && !nextParentId) return c.json({ error: 'parent_required' }, 400);

    const department = isDirection
      ? (d.department ?? existing.department)
      : (d.department && scope && isInDepartmentScope(scope, d.department) ? d.department : (scope ?? existing.department));

    const all = await governance.listProcesses();
    if (d.parentId !== undefined && nextParentId) {
      if (wouldCreateCycle(existing.id, nextParentId, all)) return c.json({ error: 'cycle' }, 400);
      const resolved = await resolveParent(c, g, nextParentId, all);
      if (resolved instanceof Response) return resolved;
    }
    const calls = d.calls !== undefined ? cleanCalls(d.calls, existing.id, all) : existing.calls;
    if (calls === 'unknown') return c.json({ error: 'unknown_called_process' }, 400);

    const trigger = d.trigger !== undefined ? d.trigger || undefined : existing.trigger;
    const sourceDocumentKey = d.sourceDocumentKey !== undefined ? d.sourceDocumentKey || undefined : existing.sourceDocumentKey;
    const { parentId: _p, trigger: _t, sourceDocumentKey: _k, rejectedAt: _ra, rejectedBy: _rb, rejectionReason: _rr, ...rest } = existing;
    const updated: ProcessRecord = {
      ...rest,
      ...(nextParentId ? { parentId: nextParentId } : {}),
      ...(trigger ? { trigger } : {}),
      ...(sourceDocumentKey ? { sourceDocumentKey } : {}),
      title: d.title,
      department,
      summary: d.summary,
      sourceKind: d.sourceKind,
      sourceLabel: d.sourceLabel,
      steps: d.steps,
      rules: d.rules,
      appliesTo: d.appliesTo ?? existing.appliesTo,
      calls,
      status: 'draft',
      targetRoles: targetRolesForDepartment(department),
      updatedAt: new Date().toISOString(),
    };
    await governance.upsertProcess(updated);
    const conflicts = await detectProcessConflicts({ process: updated, references: await references(all), llm });
    return respond(c, updated, { conflicts });
  });

  // --- Affinage par conversation ---

  app.post('/processes/:id/refine', limit, async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const existing = await editable(c, g);
    if (existing instanceof Response) return existing;
    const parsed = refineSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const all = await governance.listProcesses();
    const refs = await references(all);
    const parent = existing.parentId ? all.find((p) => p.id === existing.parentId) : undefined;
    const isDirection = isDirectionRole(g.profile.role);
    try {
      const { process, changes } = await refineProcess({
        process: existing,
        instruction: parsed.data.instruction,
        llm,
        catalog: refs,
        parentTitle: parent?.title,
        parentRules: parent ? effectiveRules(parent, all) : undefined,
        forcedDepartment: isDirection ? undefined : getManagerDepartment(g.profile as ProcessManagerIdentity, g.org),
        departmentRoles: targetRolesForDepartment,
      });
      const { rejectedAt: _ra, rejectedBy: _rb, rejectionReason: _rr, ...revised } = process;
      await governance.upsertProcess(revised);
      const conflicts = await detectProcessConflicts({ process: revised, references: refs, llm });
      return respond(c, revised, { changes, conflicts });
    } catch (err) {
      if (err instanceof LlmUnavailableError) return c.json({ error: 'llm_unavailable' }, 503);
      throw err;
    }
  });

  // --- Décision : valider ou rejeter ---

  app.post('/processes/:id/validate', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const existing = await editable(c, g);
    if (existing instanceof Response) return existing;
    if (existing.status !== 'draft') return c.json({ error: 'not_proposed' }, 409);

    const all = await governance.listProcesses();
    if (processAncestors(existing, all).some((a) => !hasValidatedVersion(a))) {
      return c.json({ error: 'parent_not_validated' }, 409);
    }

    const now = new Date().toISOString();
    const { rejectedAt: _ra, rejectedBy: _rb, rejectionReason: _rr, ...rest } = existing;
    const validated: ProcessRecord = {
      ...rest,
      status: 'validated',
      version: existing.version + 1,
      validatedAt: now,
      validatedBy: g.profile.name,
      updatedAt: now,
    };
    await governance.upsertProcess(validated);
    await governance.saveProcessVersion({
      processId: validated.id,
      version: validated.version,
      snapshot: validated,
      validatedAt: now,
      validatedBy: g.profile.name,
    });
    // Le chatbot ne doit plus servir une réponse en cache fondée sur l'ancienne version.
    clearAnswerCache();
    return respond(c, validated);
  });

  /**
   * Rejeter une révision d'un processus déjà validé rétablit sa dernière version validée.
   * Rejeter un processus jamais validé le marque « rejeté ».
   */
  app.post('/processes/:id/reject', limit, async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const existing = await editable(c, g);
    if (existing instanceof Response) return existing;
    if (existing.status !== 'draft') return c.json({ error: 'not_proposed' }, 409);
    const parsed = rejectSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const [last] = await governance.listProcessVersions(existing.id);
    if (last) {
      // Un processus appelé a pu être supprimé depuis la validation : on ne le rétablit pas dans `calls`.
      const existingIds = new Set((await governance.listProcesses()).map((p) => p.id));
      const restored: ProcessRecord = {
        ...last.snapshot,
        calls: last.snapshot.calls.filter((id) => existingIds.has(id)),
        status: 'validated',
        updatedAt: new Date().toISOString(),
      };
      await governance.upsertProcess(restored);
      return respond(c, restored, { restoredVersion: last.version });
    }

    const now = new Date().toISOString();
    const rejected: ProcessRecord = {
      ...existing,
      status: 'rejected',
      rejectedAt: now,
      rejectedBy: g.profile.name,
      ...(parsed.data.reason ? { rejectionReason: parsed.data.reason } : {}),
      updatedAt: now,
    };
    await governance.upsertProcess(rejected);
    return respond(c, rejected);
  });

  app.delete('/processes/:id', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const existing = await editable(c, g);
    if (existing instanceof Response) return existing;

    const all = await governance.listProcesses();
    if (all.some((p) => p.parentId === existing.id)) return c.json({ error: 'has_children' }, 409);

    await governance.deleteProcess(existing.id);
    // Les processus qui appelaient celui-ci n'y renvoient plus.
    for (const caller of all.filter((p) => p.calls.includes(existing.id))) {
      await governance.upsertProcess({ ...caller, calls: caller.calls.filter((id) => id !== existing.id) });
    }
    clearAnswerCache();
    return c.json({ deleted: true });
  });

  return app;
}
