import type { LlmClient, SearchKnowledge, UserIdentity } from '../agent/types.js';
import type { CanonicalEvent } from '../ingest/contract.js';
import type { KnowledgeStore } from '../rag/types.js';
import type {
  AlertAiSummary,
  AlertRecord,
  GovernanceStore,
  ProcessRecord,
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

export function targetRolesForDepartment(department: string): string[] {
  const lower = department.toLowerCase();
  if (/finance|achat|budget|compta/.test(lower)) return ['direction', 'finance'];
  if (/conform|rgpd|jurid|rh|humain|dpo/.test(lower)) return ['direction', 'hr_dpo'];
  if (/tech|ing[ée]nier|plateforme|infra|sepa|produit/.test(lower)) return ['direction', 'tech', 'hr_dpo'];
  return ['direction', 'hr_dpo'];
}

export function canViewAlert(role: string, alert: AlertRecord): boolean {
  const normalized = normalizeAppRole(role);
  if (normalized === 'direction') return true;
  if (alert.targetRoles.length > 0) {
    return alert.targetRoles.map(normalizeAppRole).includes(normalized);
  }
  if (normalized === 'hr_dpo') return alert.kind === 'legal_risk' || alert.kind === 'knowledge_concentration';
  if (normalized === 'finance') return alert.kind === 'process_drift';
  if (normalized === 'tech') return alert.kind === 'knowledge_concentration';
  return false;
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

function plainProcessText(text: string): string {
  return text
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)')
    .replace(/(\*\*|__|\x60)([^\n]+?)\1/g, '$2')
    .trim();
}

function plainProcessSteps(steps: readonly string[]): string[] {
  const result: string[] = [];
  let groupIndex: number | undefined;

  for (const rawStep of steps) {
    const lines = rawStep.trimEnd().split(/\r?\n/);
    for (const [index, rawLine] of lines.entries()) {
      const line = rawLine.trim();
      const bullet = /^[-*+•]\s+/.test(line);
      const numbered = /^\d+[.)]\s+/.test(line);
      const text = plainProcessText(line.replace(/^(?:\d+[.)]|[-*+•])\s+/, ''));
      if (!text) continue;

      if (groupIndex !== undefined && (bullet || (index > 0 && !numbered))) {
        const group = result[groupIndex]!;
        if (group.length + text.length + 1 <= 500) {
          result[groupIndex] = group + ' ' + text;
          continue;
        }
      }

      result.push(text);
      groupIndex = text.endsWith(':') || text.endsWith('：') ? result.length - 1 : undefined;
    }
  }
  return result;
}

export function cleanLegacyProcessDraft(process: ProcessRecord): ProcessRecord {
  if (process.status !== 'draft') return process;
  const hasMarkdown = [process.title, process.department, process.summary, ...process.steps, ...process.rules.map((rule) => rule.text)]
    .some((text) => plainProcessText(text) !== text.trim());
  if (!hasMarkdown) return process;

  const steps = plainProcessSteps(process.steps);
  return {
    ...process,
    title: plainProcessText(process.title) || process.title,
    department: plainProcessText(process.department) || process.department,
    summary: plainProcessText(process.summary),
    steps: steps.length > 0 ? steps : process.steps,
    rules: process.rules.map((rule) => ({ ...rule, text: plainProcessText(rule.text) || rule.text })),
  };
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

  const sourceLabel = sourceKind === 'report'
    ? `Rapport existant · ${reportName?.trim() || 'Document fourni'}`
    : sourceKind === 'microsoft'
    ? 'Microsoft 365 · Synthèse Outlook & SharePoint'
    : passages.length > 0
    ? `Google Workspace · ${passages.slice(0, 2).map((p) => p.title ?? p.documentKey).join(' + ')}`
    : 'Google Workspace · Synthèse Gmail & Google Drive';

  const fallback: ProcessRecord = {
    id: `proc-${Date.now()}`,
    title: cleanTopic,
    department: defaultDept,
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
        id: `rule-${Date.now()}-1`,
        text: `Toute exécution liée à « ${cleanTopic} » nécessite une validation écrite préalable.`,
        severity: 'critical',
      },
      {
        id: `rule-${Date.now()}-2`,
        text: 'Aucune donnée personnelle ou confidentielle ne doit être diffusée hors périmètre.',
        severity: 'critical',
      },
    ],
    targetRoles: targetRolesForDepartment(defaultDept),
    updatedAt: new Date().toISOString(),
  };

  if (!llm) return fallback;

  try {
    const contextBlock = reportText?.trim()
      ? `Rapport existant:\n${reportText.trim().slice(0, 4000)}`
      : passages.length > 0
      ? `Extraits internes trouvés:\n${passages.map((p) => `- ${p.title ?? p.documentKey}: ${p.excerpt}`).join('\n')}`
      : `Environnement: ${sourceKind}`;

    const raw = await collectLlmText(
      llm,
      [
        "Formalise un processus d’entreprise en français à partir des sources fournies.",
        'Réponds uniquement en JSON valide : {"title":"...","department":"...","summary":"...","steps":["..."],"rules":[{"text":"...","severity":"critical|warning"}]}.',
        "Tous les champs sont en texte brut, sans Markdown, puces ni numéros.",
        "Chaque étape est une action concrète à l’infinitif, avec ses conditions dans la même chaîne. Aucun titre seul. Vise 4 à 8 étapes, chacune sur une ligne de 500 caractères maximum.",
        "Chaque règle tient dans une phrase de 500 caractères maximum. Réserve critical aux obligations bloquantes ou aux risques graves établis, et utilise warning pour les autres contrôles.",
        "N’invente ni règle métier, ni approbateur, ni seuil absent des sources.",
      ].join('\n'),
      `Sujet: ${cleanTopic}\n${contextBlock}`,
      signal,
    );
    const parsed = tryParseJson(raw);
    if (!parsed) return fallback;

    const readText = (key: string) => {
      const value = parsed[key];
      return typeof value === 'string' ? plainProcessText(value) : '';
    };
    const department = readText('department') || fallback.department;
    const steps = Array.isArray(parsed['steps'])
      ? plainProcessSteps(parsed['steps'].filter((s): s is string => typeof s === 'string'))
      : fallback.steps;
    const rules = Array.isArray(parsed['rules'])
      ? parsed['rules']
          .filter((r): r is { text: string; severity?: string } => Boolean(r && typeof r === 'object' && typeof (r as { text?: unknown }).text === 'string'))
          .map((r, i) => ({
            id: `rule-${Date.now()}-${i}`,
            text: plainProcessText(r.text),
            severity: r.severity === 'warning' ? ('warning' as const) : ('critical' as const),
          }))
          .filter((rule) => rule.text.length > 0)
      : fallback.rules;

    return {
      ...fallback,
      title: readText('title') || fallback.title,
      department,
      summary: readText('summary') || fallback.summary,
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

/** Contrôle post-ingestion : écarts aux processus validés + concentration des connaissances. */
export async function evaluateIngestedEvents({
  events,
  governance,
  knowledgeStore,
}: {
  events: CanonicalEvent[];
  governance: GovernanceStore;
  knowledgeStore?: KnowledgeStore;
}): Promise<void> {
  const allProcesses = await governance.listProcesses();
  const validated = allProcesses.filter((p) => p.status === 'validated');

  // 1. Détection d'écarts aux processus validés
  for (const event of events) {
    if (event.content_type === 'regulation') continue;
    const text = `${event.title ?? ''}\n${event.content}`.toLowerCase();

    for (const proc of validated) {
      const mentionsValidationBypass =
        /sans\s+(?:double\s+)?validation|sans\s+revue|sans\s+accord|directement\s+en\s+prod|en\s+urgence\s+sans/.test(text);
      const isFinanceMatch =
        /finance|achat|factur/.test(proc.department.toLowerCase()) &&
        /factur|devis|bon\s+de\s+commande|fournisseur|rib|\d[\d\s]*€/.test(text);
      const isTechMatch =
        /ing[ée]nier|tech/.test(proc.department.toLowerCase()) &&
        /prod|d[ée]ploiement|sepa|hotfix|release/.test(text);

      if (mentionsValidationBypass && (isFinanceMatch || isTechMatch)) {
        const alertId = `alert-drift-${proc.id}-${event.source_id}`;
        await governance.upsertAlert({
          id: alertId,
          kind: 'process_drift',
          severity: 'warning',
          status: 'open',
          title: `Écart détecté : ${event.title ?? event.source_id}`,
          shortContext: `Écart vis-à-vis de « ${proc.title} »`,
          sourceLabel: `${event.source_tool} · ${event.title ?? event.source_id}`,
          sourceTool:
            event.source_tool === 'gmail' || event.source_tool === 'google_drive'
              ? event.source_tool
              : 'internal',
          createdAt: new Date().toISOString(),
          relatedProcessId: proc.id,
          relatedProcessTitle: proc.title,
          rawExcerpt: event.content.slice(0, 280),
          targetRoles: proc.targetRoles.length > 0 ? proc.targetRoles : targetRolesForDepartment(proc.department),
        });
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
        await governance.upsertAlert({
          id: `alert-know-${slug}`,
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
        });
      }
    }
  }
}
