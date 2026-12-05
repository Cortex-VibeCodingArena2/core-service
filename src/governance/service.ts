import { randomUUID } from 'node:crypto';
import type { LlmClient, SearchKnowledge, UserIdentity } from '../agent/types.js';
import type { CanonicalEvent } from '../ingest/contract.js';
import type { KnowledgeStore } from '../rag/types.js';
import { processAncestors } from './hierarchy.js';
import { findMemberByNameOrEmail, type OrgMember } from './org.js';
import { withRecipients } from './routing.js';
import type {
  AlertAiSummary,
  AlertRecord,
  GovernanceStore,
  ProcessRecord,
  ProcessRule,
  ProcessSourceKind,
} from './types.js';

const MANAGER_ROLES = new Set(['direction', 'dpo', 'hr_dpo', 'manager']);

export function normalizeAppRole(role: string): string {
  const lower = role.trim().toLowerCase();
  return lower === 'dpo' ? 'hr_dpo' : lower;
}

export function isProcessManagerRole(role: string): boolean {
  return MANAGER_ROLES.has(role.trim().toLowerCase());
}

export function isDirectionRole(role: string): boolean {
  return normalizeAppRole(role) === 'direction';
}

export function canManageProcesses(user: AlertViewer, org: readonly OrgMember[]): boolean {
  if (isProcessManagerRole(user.role)) return true;
  return org.some((m) => m.managerId === user.id);
}

export interface ProcessManagerIdentity extends AlertViewer {
  team?: string;
}

function normalizeDepartment(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function departmentFamily(department: string): string | null {
  const norm = normalizeDepartment(department);
  if (/finance|achat|budget|compta/.test(norm)) return 'finance';
  if (/conform|rgpd|jurid|rh|humain|dpo/.test(norm)) return 'hr_dpo';
  if (/tech|ingenier|plateforme|infra|sepa/.test(norm)) return 'tech';
  return null;
}

export function isInDepartmentScope(scopeDepartment: string, processDepartment: string): boolean {
  const a = normalizeDepartment(scopeDepartment);
  const b = normalizeDepartment(processDepartment);
  if (!a || !b) return false;
  if (a === b) return true;
  const famA = departmentFamily(a);
  return famA !== null && famA === departmentFamily(b);
}

export function getManagerDepartment(
  user: ProcessManagerIdentity,
  org: readonly OrgMember[],
): string | undefined {
  const member = org.find((m) => m.id === user.id);
  const dept = member?.department.trim() || user.team?.trim();
  return dept || undefined;
}

function isEnterpriseRoot(process: ProcessRecord, org: readonly OrgMember[]): boolean {
  if (process.parentId) return false;
  if (departmentFamily(process.department) !== null) return false;
  const nonDirectionDepartments = org
    .filter((m) => !isDirectionRole(m.role))
    .map((m) => m.department);
  return !nonDirectionDepartments.some((dept) => isInDepartmentScope(dept, process.department));
}

export function visibleProcessesForUser(
  user: ProcessManagerIdentity,
  org: readonly OrgMember[],
  all: readonly ProcessRecord[],
): ProcessRecord[] {
  if (isDirectionRole(user.role)) return [...all];
  if (!canManageProcesses(user, org)) return [];

  const scope = getManagerDepartment(user, org);
  const visibleIds = new Set<string>();

  for (const proc of all) {
    const inScope = scope ? isInDepartmentScope(scope, proc.department) : false;
    const byLegacyRole = canViewProcess(user.role, proc);
    const byEnterpriseRoot = isEnterpriseRoot(proc, org);

    if (inScope || byLegacyRole || byEnterpriseRoot) {
      visibleIds.add(proc.id);
      for (const ancestor of processAncestors(proc, all)) {
        visibleIds.add(ancestor.id);
      }
    }
  }

  return all.filter((p) => visibleIds.has(p.id));
}

export function canModifyProcess(
  user: ProcessManagerIdentity,
  org: readonly OrgMember[],
  process: ProcessRecord,
): boolean {
  if (isDirectionRole(user.role)) return true;
  if (!canManageProcesses(user, org)) return false;
  const scope = getManagerDepartment(user, org);
  if (!scope) return false;
  return isInDepartmentScope(scope, process.department);
}

export function targetRolesForDepartment(department: string): string[] {
  const lower = department.toLowerCase();
  if (/finance|achat|budget|compta/.test(lower)) return ['direction', 'finance'];
  if (/conform|rgpd|jurid|rh|humain|dpo/.test(lower)) return ['direction', 'hr_dpo'];
  if (/tech|ing[ée]nier|plateforme|infra|sepa|produit/.test(lower)) return ['direction', 'tech', 'hr_dpo'];
  return ['direction', 'hr_dpo'];
}

export interface AlertViewer {
  id: string;
  role: string;
}

export function canViewAlert(user: AlertViewer, alert: AlertRecord): boolean {
  const normalized = normalizeAppRole(user.role);
  if (normalized === 'direction') return true;
  if (alert.recipients.length > 0) {
    return alert.recipients.includes(user.id);
  }
  if (alert.targetRoles.length > 0) {
    return alert.targetRoles.map(normalizeAppRole).includes(normalized);
  }
  if (normalized === 'hr_dpo') return alert.kind === 'legal_risk' || alert.kind === 'knowledge_concentration';
  if (normalized === 'finance') return alert.kind === 'process_drift';
  if (normalized === 'tech') return alert.kind === 'knowledge_concentration';
  return false;
}

export function canViewOrg(user: AlertViewer, org: readonly OrgMember[]): boolean {
  if (isProcessManagerRole(user.role)) return true;
  return org.some((m) => m.managerId === user.id);
}

export function canViewProcess(role: string, process: ProcessRecord): boolean {
  const normalized = normalizeAppRole(role);
  if (normalized === 'direction') return true;
  if (!isProcessManagerRole(normalized)) return false;
  if (process.targetRoles.length === 0) return true;
  return process.targetRoles.map(normalizeAppRole).includes(normalized);
}

function tryParseJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function collectLlmText(llm: LlmClient, system: string, userPrompt: string, signal?: AbortSignal): Promise<string> {
  let out = '';
  for await (const chunk of llm.stream({
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userPrompt },
    ],
    tools: [],
    signal,
  })) {
    if (chunk.type === 'text') out += chunk.text;
  }
  return out;
}

export async function draftProcessFromContext({
  topic,
  sourceKind,
  reportText,
  reportName,
  owner,
  llm,
  search,
  user,
  signal,
  parentId,
  parentTitle,
  parentRules,
  forcedDepartment,
}: {
  topic: string;
  sourceKind: ProcessSourceKind;
  reportText?: string;
  reportName?: string;
  owner: string;
  llm?: LlmClient;
  search?: SearchKnowledge;
  user: UserIdentity;
  signal?: AbortSignal;
  parentId?: string;
  parentTitle?: string;
  parentRules?: readonly ProcessRule[];
  forcedDepartment?: string;
}): Promise<ProcessRecord> {
  const cleanTopic = topic.trim();
  const passages = !reportText?.trim() && search
    ? await search({ query: cleanTopic, user, k: 5, filters: { corpus: 'internal' } }).catch(() => [])
    : [];

  const lower = `${cleanTopic} ${reportText ?? ''}`.toLowerCase();
  let defaultDept = 'Opérations';
  if (/factur|achat|budget|paiement|fournisseur|finance/.test(lower)) defaultDept = 'Finance';
  else if (/rgpd|cnil|donn[ée]e|juridique|contrat/.test(lower)) defaultDept = 'Conformité & RGPD';
  else if (/d[ée]ploiement|code|sepa|infra|incident|tech/.test(lower)) defaultDept = 'Ingénierie';

  const resolvedDept = forcedDepartment?.trim() || defaultDept;

  const sourceLabel = sourceKind === 'report'
    ? `Rapport existant · ${reportName?.trim() || 'Document fourni'}`
    : sourceKind === 'microsoft'
    ? 'Microsoft 365 · Synthèse Outlook & SharePoint'
    : passages.length > 0
    ? `Google Workspace · ${passages.slice(0, 2).map((p) => p.title ?? p.documentKey).join(' + ')}`
    : 'Google Workspace · Synthèse Gmail & Google Drive';

  const nowTs = Date.now();
  const suffix = randomUUID().slice(0, 8);
  const fallback: ProcessRecord = {
    id: `proc-${nowTs}-${suffix}`,
    ...(parentId ? { parentId } : {}),
    title: cleanTopic,
    department: resolvedDept,
    summary: `Proposition structurée à partir des éléments disponibles sur « ${cleanTopic} ». Relisez les règles avant validation comme référence d'alerte.`,
    owner,
    status: 'draft',
    sourceKind,
    sourceLabel,
    steps: [
      `Collecter les éléments liés à « ${cleanTopic} » dans l'espace documentaire partagé.`,
      'Vérifier la conformité et le responsable opérationnel du dossier.',
      'Obtenir une validation écrite du manager habilité avant diffusion ou exécution.',
      'Archiver la version finale datée dans le dossier partagé.',
    ],
    rules: [
      {
        id: `rule-${nowTs}-${suffix}-1`,
        text: `Toute exécution liée à « ${cleanTopic} » nécessite une validation écrite préalable.`,
        severity: 'critical',
      },
      {
        id: `rule-${nowTs}-${suffix}-2`,
        text: 'Aucune donnée personnelle ou confidentielle ne doit être diffusée hors périmètre.',
        severity: 'critical',
      },
    ],
    targetRoles: targetRolesForDepartment(resolvedDept),
    updatedAt: new Date().toISOString(),
  };

  if (!llm) return fallback;

  try {
    const contextBlock = reportText?.trim()
      ? `Rapport existant:\n${reportText.trim().slice(0, 4000)}`
      : passages.length > 0
      ? `Extraits internes trouvés:\n${passages.map((p) => `- ${p.title ?? p.documentKey}: ${p.excerpt}`).join('\n')}`
      : `Environnement: ${sourceKind}`;

    const hasParentRules = Boolean(parentRules && parentRules.length > 0);
    const parentRulesBlock = hasParentRules
      ? [
          `Contraintes du processus parent${parentTitle ? ` (« ${parentTitle} »)` : ''} à respecter et décliner sans jamais les contredire :`,
          ...parentRules!.map((r) => `- (${r.severity}) ${r.text}`),
        ].join('\n')
      : '';

    const systemPrompt = hasParentRules
      ? 'Tu aides un dirigeant ou manager à formaliser un processus enfant déclinant un processus parent d\'entreprise. Le brouillon doit respecter et décliner toutes les règles effectives du parent sans jamais les contredire. Propose aussi un champ "trigger" court (300 caractères max) décrivant la situation qui déclenche ce processus (ex. "Quand un client demande un devis"). Réponds uniquement en JSON valide : {"title":"...","department":"...","summary":"...","trigger":"...","steps":["..."],"rules":[{"text":"...","severity":"critical|warning"}]}.'
      : 'Tu aides un dirigeant ou manager à formaliser un processus d\'entreprise servant de référence aux alertes. Propose aussi un champ "trigger" court (300 caractères max) décrivant la situation qui déclenche ce processus (ex. "Quand un client demande un devis"). Réponds uniquement en JSON valide : {"title":"...","department":"...","summary":"...","trigger":"...","steps":["..."],"rules":[{"text":"...","severity":"critical|warning"}]}.';

    const userPrompt = [`Sujet: ${cleanTopic}`, parentRulesBlock, contextBlock]
      .filter(Boolean)
      .join('\n\n');

    const raw = await collectLlmText(
      llm,
      systemPrompt,
      userPrompt,
      signal,
    );
    const parsed = tryParseJson(raw);
    if (!parsed) return fallback;

    const department = forcedDepartment?.trim()
      || (typeof parsed['department'] === 'string' && parsed['department'].trim()
        ? parsed['department'].trim()
        : fallback.department);
    const rawTrigger = typeof parsed['trigger'] === 'string' ? parsed['trigger'].trim() : '';
    const trigger = rawTrigger.length > 0 && rawTrigger.length <= 300 ? rawTrigger : undefined;
    const steps = Array.isArray(parsed['steps'])
      ? parsed['steps'].filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : fallback.steps;
    const rules = Array.isArray(parsed['rules'])
      ? parsed['rules']
          .filter((r): r is { text: string; severity?: string } => Boolean(r && typeof r === 'object' && typeof (r as { text?: unknown }).text === 'string'))
          .map((r, i) => ({
            id: `rule-${nowTs}-${suffix}-${i}`,
            text: r.text.trim(),
            severity: r.severity === 'warning' ? ('warning' as const) : ('critical' as const),
          }))
      : fallback.rules;

    return {
      ...fallback,
      title: typeof parsed['title'] === 'string' && parsed['title'].trim() ? parsed['title'].trim() : fallback.title,
      department,
      summary: typeof parsed['summary'] === 'string' && parsed['summary'].trim() ? parsed['summary'].trim() : fallback.summary,
      ...(trigger ? { trigger } : {}),
      steps: steps.length > 0 ? steps : fallback.steps,
      rules: rules.length > 0 ? rules : fallback.rules,
      targetRoles: targetRolesForDepartment(department),
    };
  } catch {
    return fallback;
  }
}

export async function summarizeAlertWithAi({
  alert,
  llm,
  signal,
}: {
  alert: AlertRecord;
  llm?: LlmClient;
  signal?: AbortSignal;
}): Promise<AlertAiSummary> {
  const generatedAt = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  const fallback: AlertAiSummary = alert.kind === 'process_drift'
    ? {
        summary: `Écart détecté sur ${alert.sourceLabel} vis-à-vis du processus « ${alert.relatedProcessTitle ?? 'référence'} ».`,
        impact: 'Non-respect d’une règle validée pouvant exposer l’équipe à une erreur opérationnelle ou budgétaire.',
        recommendation: 'Vérifier la pièce source et demander une régularisation écrite au responsable du processus.',
        generatedAt,
        mode: 'fallback',
      }
    : alert.kind === 'legal_risk'
    ? {
        summary: `Le contenu (${alert.sourceLabel}) présente un risque juridique (${alert.legalReference ?? 'RGPD'}) et a été bloqué avant indexation.`,
        impact: 'Exposition réglementaire tant que le fichier ou l’échange reste accessible en clair dans l’environnement source.',
        recommendation: 'Supprimer ou anonymiser la source immédiatement et informer le DPO.',
        generatedAt,
        mode: 'fallback',
      }
    : {
        summary: `${alert.relatedPerson ?? 'Un seul collaborateur'} détient l’essentiel de la documentation opérationnelle sur ce sujet.`,
        impact: 'En cas d’absence ou de départ, la continuité d’activité sur ce périmètre est directement menacée.',
        recommendation: 'Organiser une passation documentée vers un binôme et valider le runbook partagé.',
        generatedAt,
        mode: 'fallback',
      };

  if (!llm) return fallback;

  try {
    const raw = await collectLlmText(
      llm,
      'Résume cette alerte de gouvernance d\'entreprise de façon concise et actionnable. Réponds uniquement en JSON valide : {"summary":"...","impact":"...","recommendation":"..."}.',
      `Type: ${alert.kind}\nTitre: ${alert.title}\nSource: ${alert.sourceLabel}\nExtrait: ${alert.rawExcerpt}`,
      signal,
    );
    const parsed = tryParseJson(raw);
    if (
      parsed &&
      typeof parsed['summary'] === 'string' &&
      typeof parsed['impact'] === 'string' &&
      typeof parsed['recommendation'] === 'string'
    ) {
      return {
        summary: parsed['summary'].trim(),
        impact: parsed['impact'].trim(),
        recommendation: parsed['recommendation'].trim(),
        generatedAt,
        mode: 'live',
      };
    }
    return fallback;
  } catch {
    return fallback;
  }
}

const KEYWORD_STOPWORDS = new Set([
  'les', 'des', 'une', 'par', 'sur', 'est', 'pas', 'que', 'qui', 'aux', 'ces', 'ses',
  'nos', 'vos', 'mon', 'ton', 'son', 'ete', 'ont', 'non', 'oui', 'car', 'ici', 'lui',
  'moi', 'toi', 'eux', 'dans', 'pour', 'avec', 'sans', 'tout', 'tous', 'toute', 'toutes',
  'cette', 'elle', 'vous', 'nous', 'leur', 'leurs', 'etre', 'avoir', 'fait', 'faire',
  'plus', 'moins', 'peut', 'doit', 'sont', 'sera', 'ainsi', 'avant', 'apres', 'entre',
  'sous', 'vers', 'chez', 'donc', 'mais', 'comme', 'aussi', 'bien', 'tres', 'encore',
  'dont', 'alors', 'depuis', 'hors', 'lors', 'puis', 'quel', 'quelle', 'selon', 'via',
]);

function tokenizeKeywords(text: string): Set<string> {
  const folded = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const out = new Set<string>();
  for (const rawTok of folded.split(/[^a-z0-9]+/)) {
    if (rawTok.length < 3 || KEYWORD_STOPWORDS.has(rawTok)) continue;
    const tok = rawTok.length >= 4 && rawTok.endsWith('s') ? rawTok.slice(0, -1) : rawTok;
    if (!KEYWORD_STOPWORDS.has(tok)) out.add(tok);
  }
  return out;
}

/** Présélectionne les processus validés les plus pertinents pour un événement (max 3 par défaut). */
export function selectCandidateProcesses(
  event: CanonicalEvent,
  validated: readonly ProcessRecord[],
  max = 3,
): ProcessRecord[] {
  const rawEventText = `${event.title ?? ''}\n${event.content}\n${event.author.service ?? ''}`;
  const eventLower = rawEventText.toLowerCase();
  const eventTokens = tokenizeKeywords(rawEventText);

  const scored: Array<{ proc: ProcessRecord; score: number }> = [];
  for (const proc of validated) {
    let score = 0;
    const deptLower = proc.department.toLowerCase();

    if (
      /finance|achat|budget|compta|factur/.test(deptLower) &&
      /factur|devis|bon\s+de\s+commande|fournisseur|rib|budget|paiement|achat|\d[\d\s]*€/.test(eventLower)
    ) {
      score += 3;
    }
    if (
      /ing[ée]nier|tech|plateforme|infra|sepa|produit/.test(deptLower) &&
      /prod|d[ée]ploiement|sepa|hotfix|release|commit|runbook|pipeline|serveur/.test(eventLower)
    ) {
      score += 3;
    }
    if (
      /conform|rgpd|jurid|rh|humain|dpo/.test(deptLower) &&
      /rgpd|cnil|donn[ée]e|anonymis|export|csv|incident|contrat|dpo|personnel/.test(eventLower)
    ) {
      score += 3;
    }

    for (const tok of tokenizeKeywords(proc.department)) {
      if (eventTokens.has(tok)) score += 3;
    }
    for (const tok of tokenizeKeywords(proc.title)) {
      if (eventTokens.has(tok)) score += 2;
    }
    if (proc.trigger) {
      for (const tok of tokenizeKeywords(proc.trigger)) {
        if (eventTokens.has(tok)) score += 2;
      }
    }
    for (const tok of tokenizeKeywords(`${proc.steps.join(' ')} ${proc.rules.map((r) => r.text).join(' ')}`)) {
      if (eventTokens.has(tok)) score += 1;
    }

    if (score > 0) scored.push({ proc, score });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((entry) => entry.proc);
}

function matchesRegexDrift(textLower: string, proc: ProcessRecord): boolean {
  const mentionsValidationBypass =
    /sans\s+(?:double\s+)?validation|sans\s+revue|sans\s+accord|directement\s+en\s+prod|en\s+urgence\s+sans/.test(textLower);
  const isFinanceMatch =
    /finance|achat|factur/.test(proc.department.toLowerCase()) &&
    /factur|devis|bon\s+de\s+commande|fournisseur|rib|\d[\d\s]*€/.test(textLower);
  const isTechMatch =
    /ing[ée]nier|tech/.test(proc.department.toLowerCase()) &&
    /prod|d[ée]ploiement|sepa|hotfix|release/.test(textLower);
  return mentionsValidationBypass && (isFinanceMatch || isTechMatch);
}

type LlmDriftVerdict =
  | { ok: true; drift: false }
  | { ok: true; drift: true; ruleId: string | null; explanation: string }
  | { ok: false };

async function evaluateDriftWithLlm(
  llm: LlmClient,
  event: CanonicalEvent,
  proc: ProcessRecord,
  signal?: AbortSignal,
): Promise<LlmDriftVerdict> {
  try {
    const stepsBlock = proc.steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
    const rulesBlock = proc.rules.map((r) => `- [${r.id}] (${r.severity}) ${r.text}`).join('\n');
    const raw = await collectLlmText(
      llm,
      'Tu vérifies si un événement interne constitue un écart par rapport à un processus validé. Réponds uniquement en JSON valide : {"drift":true|false,"ruleId":"<id de la règle violée ou null>","explanation":"<courte explication en français>"}.',
      [
        `Processus validé : ${proc.title} (département : ${proc.department})`,
        ...(proc.trigger ? [`Déclencheur : ${proc.trigger}`] : []),
        `Étapes :\n${stepsBlock}`,
        `Règles :\n${rulesBlock}`,
        '---',
        `Événement (${event.source_tool}) : ${event.title ?? event.source_id}`,
        `Auteur : ${event.author.name ?? event.author.email ?? 'inconnu'}`,
        `Contenu :\n${event.content.slice(0, 2_000)}`,
      ].join('\n'),
      signal,
    );
    const parsed = tryParseJson(raw);
    if (!parsed || typeof parsed['drift'] !== 'boolean') return { ok: false };
    if (!parsed['drift']) return { ok: true, drift: false };

    const ruleId = typeof parsed['ruleId'] === 'string' && parsed['ruleId'].trim()
      ? parsed['ruleId'].trim()
      : null;
    const explanation = typeof parsed['explanation'] === 'string' && parsed['explanation'].trim()
      ? parsed['explanation'].trim()
      : `Écart vis-à-vis de « ${proc.title} »`;
    return { ok: true, drift: true, ruleId, explanation };
  } catch {
    return { ok: false };
  }
}

/** Contrôle post-ingestion : écarts aux processus validés + concentration des connaissances. */
export async function evaluateIngestedEvents({
  events,
  governance,
  knowledgeStore,
  llm,
  signal,
}: {
  events: CanonicalEvent[];
  governance: GovernanceStore;
  knowledgeStore?: KnowledgeStore;
  llm?: LlmClient;
  signal?: AbortSignal;
}): Promise<void> {
  const allProcesses = await governance.listProcesses();
  const validated = allProcesses.filter((p) => p.status === 'validated');
  const org = await governance.listOrgMembers();

  // 1. Détection d'écarts aux processus validés (LLM optionnel avec fallback regex)
  for (const event of events) {
    if (event.content_type === 'regulation') continue;
    const text = `${event.title ?? ''}\n${event.content}`.toLowerCase();
    const authorMember =
      findMemberByNameOrEmail(org, event.author.name) ??
      findMemberByNameOrEmail(org, event.author.email) ??
      findMemberByNameOrEmail(org, event.author.id) ??
      findMemberByNameOrEmail(org, event.owner_user_id);
    const relatedPerson = authorMember?.name ?? (event.author.name?.trim() || event.author.email?.trim() || undefined);

    const candidates = llm ? selectCandidateProcesses(event, validated, 3) : validated;

    for (const proc of candidates) {
      let detected = false;
      let severity: 'critical' | 'warning' = 'warning';
      let shortContext = `Écart vis-à-vis de « ${proc.title} »`;

      if (llm) {
        const verdict = await evaluateDriftWithLlm(llm, event, proc, signal);
        if (verdict.ok) {
          if (verdict.drift) {
            detected = true;
            const matchedRule = verdict.ruleId ? proc.rules.find((r) => r.id === verdict.ruleId) : undefined;
            severity = matchedRule?.severity ?? 'warning';
            shortContext = verdict.explanation;
          }
        } else if (matchesRegexDrift(text, proc)) {
          detected = true;
        }
      } else if (matchesRegexDrift(text, proc)) {
        detected = true;
      }

      if (detected) {
        const alertId = `alert-drift-${proc.id}-${event.source_id}`;
        const existing = await governance.getAlert(alertId);
        await governance.upsertAlert(
          withRecipients(
            {
              id: alertId,
              kind: 'process_drift',
              severity,
              status: 'open',
              title: `Écart détecté : ${event.title ?? event.source_id}`,
              shortContext,
              sourceLabel: `${event.source_tool} · ${event.title ?? event.source_id}`,
              sourceTool:
                event.source_tool === 'gmail' || event.source_tool === 'google_drive'
                  ? event.source_tool
                  : 'internal',
              createdAt: new Date().toISOString(),
              relatedProcessId: proc.id,
              relatedProcessTitle: proc.title,
              relatedPerson,
              rawExcerpt: event.content.slice(0, 280),
              targetRoles: proc.targetRoles.length > 0 ? proc.targetRoles : targetRolesForDepartment(proc.department),
              readBy: existing?.readBy ?? [],
            },
            org,
            allProcesses,
          ),
        );
      }
    }
  }

  // 2. Détection de concentration des connaissances (Bus Factor = 1)
  if (knowledgeStore?.listDocuments) {
    const docs = await knowledgeStore.listDocuments({ corpus: 'internal' });
    const byTopic = new Map<string, Map<string, number>>();
    for (const doc of docs) {
      const topic = String(doc.metadata['topic'] ?? doc.metadata['domain_area'] ?? '').trim();
      const author = doc.authorName ?? doc.authorEmail;
      if (!topic || !author) continue;
      const authors = byTopic.get(topic) ?? new Map<string, number>();
      authors.set(author, (authors.get(author) ?? 0) + 1);
      byTopic.set(topic, authors);
    }

    for (const [topic, authors] of byTopic.entries()) {
      const total = [...authors.values()].reduce((s, n) => s + n, 0);
      if (total < 3) continue;
      const [topAuthor, topCount] = [...authors.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
      const pct = Math.round((topCount / total) * 100);
      if (pct >= 80 && topAuthor) {
        const slug = topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
        const alertId = `alert-know-${slug}`;
        const existing = await governance.getAlert(alertId);
        await governance.upsertAlert(
          withRecipients(
            {
              id: alertId,
              kind: 'knowledge_concentration',
              severity: 'critical',
              status: 'open',
              title: `Concentration critique sur « ${topic} »`,
              shortContext: `${topAuthor} concentre ${pct} % de la documentation (${topCount}/${total} documents)`,
              sourceLabel: `Analyse corpus · ${total} documents indexés`,
              sourceTool: 'internal',
              createdAt: new Date().toISOString(),
              relatedPerson: topAuthor,
              rawExcerpt: `${topAuthor} est l'auteur unique de ${topCount} documents sur ${total} concernant « ${topic} ».`,
              targetRoles: ['direction', 'hr_dpo', 'tech'],
              readBy: existing?.readBy ?? [],
            },
            org,
            allProcesses,
          ),
        );
      }
    }
  }
}
