import type { LlmClient } from '../agent/types.js';
import type { CanonicalEvent } from '../ingest/contract.js';
import type { KnowledgeStore } from '../rag/types.js';
import { effectiveRules, processAncestors } from './hierarchy.js';
import { referenceProcesses } from './processes.js';
import { findMemberByNameOrEmail, type OrgMember } from './org.js';
import { withRecipients } from './routing.js';
import { SEED_ROOT_PROCESS_ID } from './store.js';
import { collectLlmText, tokenizeKeywords, tryParseJson } from './text.js';
import type {
  AlertAiSummary,
  AlertRecord,
  GovernanceStore,
  ProcessRecord,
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

/**
 * Présélectionne les processus validés les plus pertinents pour un événement (max 3 par défaut).
 * La charte générale (`proc-company-00`) n'est retenue en candidate que si aucun processus
 * de département n'obtient un score strictement positif.
 */
export function selectCandidateProcesses(
  event: CanonicalEvent,
  validated: readonly ProcessRecord[],
  max = 3,
): ProcessRecord[] {
  const rawEventText = `${event.title ?? ''}\n${event.content}\n${event.author.service ?? ''}`;
  const eventLower = rawEventText.toLowerCase().replace(/\s+/g, ' ');
  const eventTokens = tokenizeKeywords(rawEventText);

  const scoredDept: Array<{ proc: ProcessRecord; score: number }> = [];
  const scoredGeneral: Array<{ proc: ProcessRecord; score: number }> = [];
  for (const proc of validated) {
    if (proc.appliesTo.sources.length > 0 && !proc.appliesTo.sources.includes(event.source_tool)) continue;
    let score = 0;
    const deptLower = proc.department.toLowerCase();

    if (
      /finance|achat|budget|compta|factur/.test(deptLower) &&
      /factur|devis|bon\s+de\s+commande|\bbdc\b|fournisseur|rib|iban|virement|budget|paiement|achat|\d ?€/.test(eventLower)
    ) {
      score += 3;
    }
    if (
      /ing[ée]nier|tech|plateforme|infra|sepa|produit/.test(deptLower) &&
      /prod|d[ée]ploiement|d[ée]ploy|sepa|hotfix|correctif|release|commit|runbook|pipeline|serveur/.test(eventLower)
    ) {
      score += 3;
    }
    if (
      /conform|rgpd|jurid|rh|humain|dpo/.test(deptLower) &&
      /rgpd|cnil|donn[ée]e|anonymis|export|csv|incident|contrat|dpo|personnel/.test(eventLower)
    ) {
      score += 3;
    }

    for (const tok of tokenizeKeywords(proc.appliesTo.keywords.join(' '))) {
      if (eventTokens.has(tok)) score += 3;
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

    if (score > 0) {
      if (proc.id === SEED_ROOT_PROCESS_ID) scoredGeneral.push({ proc, score });
      else scoredDept.push({ proc, score });
    }
  }

  const pool = scoredDept.length > 0 ? scoredDept : scoredGeneral;
  return pool
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((entry) => entry.proc);
}

function normalizeForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .toLowerCase();
}

const REFERENCE_DOC_TITLE_PREFIX_RE = /^(?:procedures?|politiques?|notes?\s+internes?|runbooks?)(?:[^a-z0-9]|$)/;

/**
 * Détermine si un événement est un document de référence (procédure, politique, note interne,
 * runbook ou document rattaché à un processus via `metadata.process`), qui décrit les règles
 * et ne doit jamais déclencher d'alerte d'écart de processus.
 */
export function isReferenceDocument(
  event: Pick<CanonicalEvent, 'content_type' | 'title' | 'metadata'>,
): boolean {
  const type = String(event.content_type).trim().toLowerCase();
  if (type !== 'doc' && type !== 'document') return false;

  const processMeta = event.metadata?.['process'];
  if (typeof processMeta === 'string' ? processMeta.trim().length > 0 : Boolean(processMeta)) {
    return true;
  }

  const normalizedTitle = normalizeForMatch(event.title ?? '').trim().replace(/\s+/g, ' ');
  if (!normalizedTitle) return false;

  return REFERENCE_DOC_TITLE_PREFIX_RE.test(normalizedTitle) || normalizedTitle.includes('runbook');
}

const REGEX_DRIFT_BYPASS_PATTERNS: readonly RegExp[] = [
  // Motifs existants
  /\bsans\s+(?:double\s+)?validation\b/,
  /\bsans\s+revue\b/,
  /\bsans\s+accord\b/,
  /\bdirectement\s+en\s+prod(?:uction)?\b/,
  /\ben\s+urgence\s+sans\b/,
  // Accord oral / verbal
  /\ba\s+l'oral\b/,
  /\baccord\s+(?:oral|verbal)\b/,
  /\bvalidee?s?\s+(?:oralement|verbalement)\b/,
  // Absence d'attente de la validation / relecture / revue
  /\bpas\s+attendu\s+(?:ta|la|votre|sa|leur|de)\s+(?:double\s+)?(?:validation|relecture|revue)\b/,
  /\bsans\s+attendre\s+(?:la|ta|votre|sa|leur|de|une?)\s+(?:double\s+)?(?:validation|relecture|revue)\b/,
  /\bsans\s+relecture\b/,
  // Absence de contre-appel
  /\bsans\s+contre[\s-]appel\b/,
  /\bpas\s+(?:fait|effectue|realise|passe)\s+de\s+contre[\s-]appel\b/,
  /\bpas\s+de\s+contre[\s-]appel\b/,
  /\bsans\s+rappeler\b/,
];

const TECH_DRIFT_SIGNALS: readonly RegExp[] = [
  /\bprod(?:uction)?\b/,
  /\bdeploiements?\b|\bdeploye[ers]?\b/,
  /\bcorrectifs?\b/,
  /\bhotfix(?:es)?\b/,
  /\breleases?\b/,
  /\brelectures?\b/,
  /\brevue\s+(?:de\s+code|croisee|par\s+un\s+pair)\b/,
];

const FINANCE_DRIFT_SIGNALS: readonly RegExp[] = [
  /\bbon\s+de\s+commande\b/,
  /\bbdc\b/,
  /\bfactures?\b/,
  /\bfournisseurs?\b/,
  /\brib\b/,
  /\biban\b/,
  /\bvirements?\b/,
  /\d[\s\u00a0]?€/,
  /\bdevis\b/,
];

type RegexDriftDomain = 'finance' | 'tech';

function regexDriftDomainForDepartment(department: string): RegexDriftDomain | null {
  const norm = normalizeForMatch(department);
  if (/finance|achat|factur|budget|compta/.test(norm)) return 'finance';
  if (/ingenier|tech|plateforme|infra/.test(norm)) return 'tech';
  return null;
}

function countSignalMatches(normalizedText: string, patterns: readonly RegExp[]): number {
  let count = 0;
  for (const pattern of patterns) {
    if (pattern.test(normalizedText)) count += 1;
  }
  return count;
}

/**
 * Sélectionne au plus un processus validé correspondant à un écart en mode regex (sans LLM).
 *
 * Règles de sélection :
 * - Nécessite un motif de contournement (validation, revue/relecture, accord oral, contre-appel, prod directe).
 * - Compare le score d'indices métier Tech vs Finance ; seul le département au score strictement supérieur est retenu.
 * - En cas d'égalité stricte entre Tech et Finance (`tech === finance`), retourne `null` afin d'éviter toute alerte
 *   ambiguë ou fuite vers un département non concerné.
 * - Si plusieurs processus validés appartiennent au département gagnant, retient celui qui maximise le recouvrement
 *   lexical (titre, déclencheur, étapes, règles), puis le premier par `id` croissant de façon déterministe.
 */
export function selectRegexDriftProcess(
  event: Pick<CanonicalEvent, 'title' | 'content' | 'author'>,
  validated: readonly ProcessRecord[],
): ProcessRecord | null {
  const rawText = `${event.title ?? ''}\n${event.content}`;
  const normalizedText = normalizeForMatch(rawText);
  if (!REGEX_DRIFT_BYPASS_PATTERNS.some((pattern) => pattern.test(normalizedText))) {
    return null;
  }

  const financeScore = countSignalMatches(normalizedText, FINANCE_DRIFT_SIGNALS);
  const techScore = countSignalMatches(normalizedText, TECH_DRIFT_SIGNALS);
  if (financeScore === 0 && techScore === 0) return null;
  if (financeScore === techScore) return null;

  const winningDomain: RegexDriftDomain = techScore > financeScore ? 'tech' : 'finance';
  const matches = validated.filter((proc) => regexDriftDomainForDepartment(proc.department) === winningDomain);
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0]!;

  const eventTokens = tokenizeKeywords(`${rawText}\n${event.author.service ?? ''}`);
  const ranked = matches
    .map((proc) => {
      let keywordScore = 0;
      for (const tok of tokenizeKeywords(proc.title)) {
        if (eventTokens.has(tok)) keywordScore += 2;
      }
      if (proc.trigger) {
        for (const tok of tokenizeKeywords(proc.trigger)) {
          if (eventTokens.has(tok)) keywordScore += 2;
        }
      }
      for (const tok of tokenizeKeywords(`${proc.steps.join(' ')} ${proc.rules.map((r) => r.text).join(' ')}`)) {
        if (eventTokens.has(tok)) keywordScore += 1;
      }
      return { proc, keywordScore };
    })
    .sort((a, b) => b.keywordScore - a.keywordScore || a.proc.id.localeCompare(b.proc.id));

  return ranked[0]!.proc;
}

export type LlmDriftVerdict =
  | { ok: true; drift: false }
  | {
      ok: true;
      drift: true;
      processId: string;
      ruleId: string;
      evidence: string;
      explanation: string;
    }
  | { ok: false };

const DRIFT_EVAL_SYSTEM_PROMPT = [
  "Tu es un auditeur interne strict. Tu vérifies si un événement interne (e-mail, message, document) révèle un écart EXPLICITE par rapport à l'un des processus validés candidats fournis.",
  '',
  'Règles strictes :',
  "- Il n'y a écart (`drift: true`) QUE si le contenu décrit EXPLICITEMENT une action effectivement réalisée ou décidée qui contredit directement une règle précise d'un processus candidat (ex. « validé à l'oral », « pas attendu ta validation écrite », « poussé en prod sans relecture », « nouveau RIB saisi sans rappeler le fournisseur », « pas fait de contre-appel »).",
  "- L'absence de mention d'une étape, d'une validation, d'une documentation ou d'une précaution n'est PAS un écart.",
  "- Une question, une planification, une information, un compte rendu neutre, une demande de validation ou une demande externe non encore exécutée ne sont PAS des écarts.",
  '- Choisis au plus UN seul processus candidat et UNE seule règle effectivement contredite.',
  '- En cas de doute, réponds toujours `drift: false`.',
  "- Si une phrase de l'événement reconnaît explicitement l'écart (ex. « je n'ai pas fait de contre-appel », « je n'ai pas attendu ta validation écrite »), cite de préférence cette phrase, en un seul extrait continu.",
  "- L'explication ne doit jamais reposer sur l'absence de mention (« sans mention de… », « ne mentionne pas… ») : dans ce cas réponds `drift: false`.",
  '- `evidence` doit être une citation EXACTE et courte copiée mot pour mot du titre ou du contenu de l\'événement prouvant l\'écart.',
  '',
  'Réponds uniquement en JSON valide :',
  '{"drift":true|false,"processId":"<id exact d\'un processus candidat ou null>","ruleId":"<id exact d\'une règle de ce processus ou null>","evidence":"<citation EXACTE courte du contenu ou null>","explanation":"<courte explication en français>"}',
].join('\n');

/**
 * Normalise un texte pour vérifier qu'une citation (`evidence`) apparaît bien dans l'événement :
 * minuscules, espaces compressés, guillemets et apostrophes typographiques unifiés.
 */
export function normalizeEvidenceText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\u2018\u2019\u201A\u201B\u02BC`]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/« ?/g, '"')
    .replace(/ ?»/g, '"')
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .toLowerCase()
    .trim();
}

function stripOuterQuotes(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  const pairs: ReadonlyArray<[string, string]> = [
    ['"', '"'],
    ['«', '»'],
    ['\u201C', '\u201D'],
  ];
  for (const [open, close] of pairs) {
    if (trimmed.length >= 2 && trimmed.startsWith(open) && trimmed.endsWith(close)) {
      return trimmed.slice(open.length, trimmed.length - close.length).trim();
    }
  }
  return trimmed;
}

function trimEvidenceFragment(fragment: string): string {
  const padding = /["' ]/;
  let start = 0;
  let end = fragment.length;
  while (start < end && padding.test(fragment.charAt(start))) start++;
  while (end > start && padding.test(fragment.charAt(end - 1))) end--;
  return fragment.slice(start, end);
}

export function evidenceMatchesEvent(
  evidence: string,
  event: Pick<CanonicalEvent, 'title' | 'content'>,
): boolean {
  let needle = normalizeEvidenceText(evidence);
  if (needle.length >= 2 && needle.startsWith('"') && needle.endsWith('"')) {
    needle = needle.slice(1, -1).trim();
  }
  // Le modèle relie souvent deux passages par « ... » : chaque fragment doit figurer dans l'événement.
  const fragments = needle
    .split(/\[ ?(?:\.{3}|…) ?\]|\( ?(?:\.{3}|…) ?\)|\.{3,}|…/)
    .map(trimEvidenceFragment)
    .filter((fragment) => fragment.length > 0);
  if (fragments.length === 0) return false;

  const title = normalizeEvidenceText(event.title ?? '');
  const content = normalizeEvidenceText(event.content);
  return fragments.every(
    (fragment) =>
      fragment.length >= 3 &&
      /[\p{L}\p{N}]/u.test(fragment) &&
      (title.includes(fragment) || content.includes(fragment)),
  );
}

/** Explication qui trahit un écart « par absence de mention », explicitement exclu par le prompt. */
const ABSENCE_OF_MENTION_RE =
  /\b(?:sans|aucune?|pas de|ne)\s+(?:\S+\s+){0,2}(?:mention|mentionn\w*|pr[ée]cis\w*|indiqu\w*)\b|\bne\s+(?:mentionne|pr[ée]cise|indique|fait\s+(?:pas|aucune)\s+(?:mention|[ée]tat))\b/i;

export function explanationReliesOnMissingMention(explanation: string): boolean {
  return ABSENCE_OF_MENTION_RE.test(explanation);
}

function formatDriftShortContext(explanation: string, evidence: string): string {
  const cleanEvidence = stripOuterQuotes(evidence);
  if (!cleanEvidence) return explanation;
  if (normalizeEvidenceText(explanation).includes(normalizeEvidenceText(cleanEvidence))) {
    return explanation;
  }
  return `${explanation} (« ${cleanEvidence} »)`;
}

export async function evaluateDriftWithLlm(
  llm: LlmClient,
  event: CanonicalEvent,
  candidates: readonly ProcessRecord[],
  references: readonly ProcessRecord[] = candidates,
  signal?: AbortSignal,
): Promise<LlmDriftVerdict> {
  const bounded = candidates.slice(0, 3);
  if (bounded.length === 0) return { ok: true, drift: false };

  try {
    const processesBlock = bounded
      .map((proc, index) => {
        const stepsBlock = proc.steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n');
        const rulesBlock = effectiveRules(proc, references)
          .map((r) => `  - [${r.id}] (${r.severity}) ${r.text}${r.signal ? ` — se voit dans : ${r.signal}` : ''}`)
          .join('\n');
        return [
          `### Processus ${index + 1} — id: ${proc.id}`,
          `Titre : ${proc.title}`,
          `Département : ${proc.department}`,
          ...(proc.trigger ? [`Déclencheur : ${proc.trigger}`] : []),
          ...(proc.appliesTo.description ? [`S'applique à : ${proc.appliesTo.description}`] : []),
          `Étapes :\n${stepsBlock}`,
          `Règles :\n${rulesBlock}`,
        ].join('\n');
      })
      .join('\n\n');

    const raw = await collectLlmText(
      llm,
      DRIFT_EVAL_SYSTEM_PROMPT,
      [
        'Processus validés candidats :',
        processesBlock,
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

    // Garde-fous déterministes : processId candidat, ruleId appartenant au processus, evidence exacte présente dans l'événement.
    const processId = typeof parsed['processId'] === 'string' ? parsed['processId'].trim() : '';
    const proc = bounded.find((candidate) => candidate.id === processId);
    if (!proc) return { ok: true, drift: false };

    const ruleId = typeof parsed['ruleId'] === 'string' ? parsed['ruleId'].trim() : '';
    const rule = effectiveRules(proc, references).find((r) => r.id === ruleId);
    if (!rule) return { ok: true, drift: false };

    const rawEvidence = typeof parsed['evidence'] === 'string' ? parsed['evidence'].trim() : '';
    if (!rawEvidence || !evidenceMatchesEvent(rawEvidence, event)) {
      return { ok: true, drift: false };
    }

    const explanation = typeof parsed['explanation'] === 'string' && parsed['explanation'].trim()
      ? parsed['explanation'].trim()
      : `Écart vis-à-vis de « ${proc.title} »`;
    if (explanationReliesOnMissingMention(explanation)) return { ok: true, drift: false };

    return {
      ok: true,
      drift: true,
      processId: proc.id,
      ruleId: rule.id,
      evidence: stripOuterQuotes(rawEvidence),
      explanation,
    };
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
  // Référence = dernière version validée : une révision en cours ne change pas les alertes.
  const validated = referenceProcesses(allProcesses, await governance.latestProcessVersions());
  const org = await governance.listOrgMembers();

  // 1. Détection d'écarts aux processus validés (LLM optionnel avec fallback regex)
  for (const event of events) {
    if (event.content_type === 'regulation' || isReferenceDocument(event)) continue;
    const authorMember =
      findMemberByNameOrEmail(org, event.author.name) ??
      findMemberByNameOrEmail(org, event.author.email) ??
      findMemberByNameOrEmail(org, event.author.id) ??
      findMemberByNameOrEmail(org, event.owner_user_id);
    const relatedPerson = authorMember?.name ?? (event.author.name?.trim() || event.author.email?.trim() || undefined);

    const upsertDriftAlert = async (
      proc: ProcessRecord,
      severity: 'critical' | 'warning',
      shortContext: string,
    ) => {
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
    };

    if (!llm) {
      const matchedProc = selectRegexDriftProcess(event, validated);
      if (matchedProc) {
        await upsertDriftAlert(matchedProc, 'warning', `Écart vis-à-vis de « ${matchedProc.title} »`);
      }
      continue;
    }

    let candidates = selectCandidateProcesses(event, validated, 3);
    if (candidates.length === 0) {
      // La présélection LLM est plus étroite que la regex : on soumet au LLM le processus que la regex
      // aurait signalé, pour qu'un écart détecté sans LLM ne disparaisse pas une fois le LLM configuré
      // (et que le repli regex s'applique encore si le LLM échoue, ex. clé 401).
      const regexProc = selectRegexDriftProcess(event, validated);
      if (!regexProc) continue;
      candidates = [regexProc];
    }

    const verdict = await evaluateDriftWithLlm(llm, event, candidates, validated, signal);
    if (verdict.ok) {
      if (verdict.drift) {
        const proc = candidates.find((p) => p.id === verdict.processId);
        const rule = proc ? effectiveRules(proc, validated).find((r) => r.id === verdict.ruleId) : undefined;
        if (proc && rule) {
          await upsertDriftAlert(
            proc,
            rule.severity,
            formatDriftShortContext(verdict.explanation, verdict.evidence),
          );
        }
      }
    } else {
      const fallbackProc = selectRegexDriftProcess(event, validated);
      if (fallbackProc) {
        await upsertDriftAlert(fallbackProc, 'warning', `Écart vis-à-vis de « ${fallbackProc.title} »`);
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
