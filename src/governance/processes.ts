import { randomUUID } from 'node:crypto';
import type { LlmClient } from '../agent/types.js';
import { effectiveRules, processAncestors, type EffectiveProcessRule } from './hierarchy.js';
import { collectLlmText, tokenizeKeywords, tryParseJson } from './text.js';
import { EMPTY_SCOPE, type GovernanceStore, type ProcessRecord, type ProcessRule, type ProcessScope, type ProcessSourceKind, type ProcessVersion } from './types.js';

/** Texte de document envoyé au modèle : au-delà, le brouillon se fait sur le début du document. */
export const MAX_DOCUMENT_CHARS = 24_000;
const MAX_STEPS = 20;
const MAX_RULES = 20;
const SOURCE_TOOL = /^[a-z0-9_]{2,40}$/;

export interface ProcessConflict {
  processId: string;
  title: string;
  kind: 'overlap' | 'contradiction';
  explanation: string;
}

// ---------------------------------------------------------------------------
// Versions de référence
// ---------------------------------------------------------------------------

/**
 * Version de référence de chaque processus : la dernière version validée.
 * Un processus validé sans copie figée (données antérieures aux versions) sert lui-même de référence.
 * Un processus en cours de révision garde donc sa version validée pour les alertes et le chatbot.
 */
export function referenceProcesses(
  all: readonly ProcessRecord[],
  versions: readonly ProcessVersion[],
): ProcessRecord[] {
  const latest = new Map<string, ProcessVersion>();
  for (const v of versions) {
    const current = latest.get(v.processId);
    if (!current || v.version > current.version) latest.set(v.processId, v);
  }
  const refs: ProcessRecord[] = [];
  for (const proc of all) {
    const snapshot = latest.get(proc.id)?.snapshot;
    if (snapshot) refs.push({ ...snapshot, status: 'validated' });
    else if (proc.status === 'validated') refs.push(proc);
  }
  return refs;
}

// ---------------------------------------------------------------------------
// Normalisation de la sortie du modèle
// ---------------------------------------------------------------------------

function plainMarkdownLinks(text: string): string {
  const linkStart = /\[([^\]\n]*)(?:\]\((https?:\/\/))?/g;
  const parts: string[] = [];
  let previousLinkEnd = 0;
  let urlEnd = 0;

  for (let match = linkStart.exec(text); match; match = linkStart.exec(text)) {
    const [, label, protocol] = match;
    if (!label || !protocol) continue;

    const urlBodyStart = linkStart.lastIndex;
    // Reuse the boundary for overlapping candidates in an unterminated URL.
    urlEnd = Math.max(urlEnd, urlBodyStart);
    while (urlEnd < text.length && !/[)\s]/.test(text.charAt(urlEnd))) urlEnd++;
    if (urlEnd === urlBodyStart || text.charAt(urlEnd) !== ')') continue;

    const url = protocol + text.slice(urlBodyStart, urlEnd);
    parts.push(text.slice(previousLinkEnd, match.index), `${label} (${url})`);
    previousLinkEnd = urlEnd + 1;
    linkStart.lastIndex = previousLinkEnd;
  }

  parts.push(text.slice(previousLinkEnd));
  return parts.join('');
}

function plainProcessText(text: string): string {
  const withoutHeadings = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  return plainMarkdownLinks(withoutHeadings)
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

function modelText(value: unknown): unknown {
  return typeof value === 'string' ? plainProcessText(value) : value;
}

function str(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, max) : undefined;
}

function strList(value: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .map((v) => str(v, maxLen))
    .filter((v): v is string => v !== undefined)
    .slice(0, maxItems);
  return out.length > 0 ? out : undefined;
}

function parseScope(value: unknown, fallback: ProcessScope): ProcessScope {
  if (!value || typeof value !== 'object') return fallback;
  const raw = value as Record<string, unknown>;
  const keywords = strList(raw['keywords'], 12, 40)?.map((k) => k.toLowerCase());
  const sources = (strList(raw['sources'], 8, 40) ?? []).map((s) => s.toLowerCase()).filter((s) => SOURCE_TOOL.test(s));
  return {
    description: str(raw['description'], 500) ?? fallback.description,
    keywords: keywords ?? fallback.keywords,
    sources,
  };
}

function parseRules(value: unknown, idPrefix: string, previous: readonly ProcessRule[]): ProcessRule[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const known = new Map(previous.map((r) => [r.id, r]));
  const rules: ProcessRule[] = [];
  value.forEach((item, i) => {
    if (!item || typeof item !== 'object') return;
    const raw = item as Record<string, unknown>;
    const text = str(modelText(raw['text']), 500);
    if (!text) return;
    const keptId = typeof raw['id'] === 'string' && known.has(raw['id']) ? raw['id'] : undefined;
    const signal = str(modelText(raw['signal']), 300);
    rules.push({
      id: keptId ?? `${idPrefix}-${i + 1}`,
      text,
      severity: raw['severity'] === 'warning' ? 'warning' : 'critical',
      ...(signal ? { signal } : {}),
    });
  });
  return rules.length > 0 ? rules.slice(0, MAX_RULES) : undefined;
}

function parseCalls(value: unknown, allowed: ReadonlySet<string>, selfId: string): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && allowed.has(v) && v !== selfId))];
}

/** Applique la sortie JSON du modèle sur une base, champ par champ : un champ absent ou invalide garde la base. */
function mergeModelOutput(
  base: ProcessRecord,
  parsed: Record<string, unknown>,
  { catalogIds, forcedDepartment, rulePrefix }: { catalogIds: ReadonlySet<string>; forcedDepartment?: string; rulePrefix: string },
): ProcessRecord {
  const trigger = str(modelText(parsed['trigger']), 300);
  const merged: ProcessRecord = {
    ...base,
    title: str(modelText(parsed['title']), 200) ?? base.title,
    department: forcedDepartment?.trim() || str(modelText(parsed['department']), 100) || base.department,
    summary: str(modelText(parsed['summary']), 2_000) ?? base.summary,
    steps: strList(Array.isArray(parsed['steps']) ? plainProcessSteps(parsed['steps'].filter((step): step is string => typeof step === 'string')) : undefined, MAX_STEPS, 500) ?? base.steps,
    rules: parseRules(parsed['rules'], rulePrefix, base.rules) ?? base.rules,
    appliesTo: parseScope(parsed['appliesTo'], base.appliesTo),
    calls: 'calls' in parsed ? parseCalls(parsed['calls'], catalogIds, base.id) : base.calls,
  };
  if (trigger) merged.trigger = trigger;
  return merged;
}

const JSON_SHAPE =
  '{"title":"...","department":"...","summary":"...","trigger":"situation qui déclenche le processus (300 caractères max)",' +
  '"steps":["étape 1","étape 2"],' +
  '"rules":[{"id":"id existant ou absent","text":"règle vérifiable","severity":"critical|warning","signal":"où un écart se verrait (mail, document, ticket)"}],' +
  '"appliesTo":{"description":"à quoi le processus s\'applique, en une phrase","keywords":["mots-clés en minuscules"],"sources":["gmail|google_drive|google_calendar|outlook|sharepoint|teams"]},' +
  '"calls":["id d\'un processus du catalogue appelé par celui-ci"]}';

function catalogBlock(catalog: readonly ProcessRecord[], selfId?: string): string {
  const entries = catalog.filter((p) => p.id !== selfId).slice(0, 40);
  if (entries.length === 0) return '';
  return [
    'Catalogue des processus existants (pour "calls" : ne cite que ces identifiants, et seulement si une étape renvoie vraiment à ce processus) :',
    ...entries.map((p) => `- [${p.id}] ${p.title} (${p.department})`),
  ].join('\n');
}

function parentBlock(parentTitle?: string, parentRules?: readonly EffectiveProcessRule[]): string {
  if (!parentRules || parentRules.length === 0) return '';
  return [
    `Règles du processus parent${parentTitle ? ` « ${parentTitle} »` : ''}, à respecter et décliner sans jamais les contredire :`,
    ...parentRules.map((r) => `- (${r.severity}) ${r.text}`),
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Brouillon à partir d'un document
// ---------------------------------------------------------------------------

function guessDepartment(text: string): string {
  const lower = text.toLowerCase();
  if (/factur|achat|budget|paiement|fournisseur|finance/.test(lower)) return 'Finance';
  if (/rgpd|cnil|donn[ée]e|juridique|contrat/.test(lower)) return 'Conformité & RGPD';
  if (/d[ée]ploiement|code|sepa|infra|incident|tech/.test(lower)) return 'Ingénierie';
  return 'Opérations';
}

/** Étapes lues directement dans le document (« 1. … », « - … ») quand le modèle n'est pas disponible. */
function stepsFromDocument(text: string): string[] {
  const numbered = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\d{1,2}[.)]\s+\S/.test(line))
    .map((line) => line.replace(/^\d{1,2}[.)]\s+/, '').slice(0, 500));
  return numbered.slice(0, MAX_STEPS);
}

export async function draftProcessFromDocument({
  documentText,
  documentName,
  topic,
  sourceKind,
  sourceDocumentKey,
  owner,
  llm,
  signal,
  parentId,
  parentTitle,
  parentRules,
  forcedDepartment,
  catalog = [],
  departmentRoles,
}: {
  documentText: string;
  documentName?: string;
  topic?: string;
  sourceKind: ProcessSourceKind;
  sourceDocumentKey?: string;
  owner: string;
  llm?: LlmClient;
  signal?: AbortSignal;
  parentId?: string;
  parentTitle?: string;
  parentRules?: readonly EffectiveProcessRule[];
  forcedDepartment?: string;
  catalog?: readonly ProcessRecord[];
  departmentRoles: (department: string) => string[];
}): Promise<ProcessRecord> {
  const text = documentText.trim().slice(0, MAX_DOCUMENT_CHARS);
  const title = topic?.trim() || documentName?.replace(/\.[a-z0-9]{2,5}$/i, '').trim() || 'Processus sans titre';
  const department = forcedDepartment?.trim() || guessDepartment(`${title}\n${text}`);
  const id = `proc-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const rulePrefix = `rule-${id.slice(5)}`;
  const steps = stepsFromDocument(text);

  const fallback: ProcessRecord = {
    id,
    ...(parentId ? { parentId } : {}),
    title,
    department,
    summary: `Processus tiré de « ${documentName?.trim() || title} ». Relisez les étapes et les règles avant de valider.`,
    owner,
    status: 'draft',
    version: 0,
    sourceKind,
    sourceLabel: documentName?.trim() ? `Document · ${documentName.trim()}` : 'Texte fourni',
    ...(sourceDocumentKey ? { sourceDocumentKey } : {}),
    steps: steps.length > 0 ? steps : ['À compléter : décrivez les étapes du processus dans l\'ordre.'],
    rules: [],
    appliesTo: { ...EMPTY_SCOPE, description: title, keywords: [...tokenizeKeywords(title)].slice(0, 8) },
    calls: [],
    targetRoles: departmentRoles(department),
    updatedAt: new Date().toISOString(),
  };

  if (!llm) return fallback;

  const system = [
    'Écris les champs en texte brut, sans Markdown, puces ou numérotation. Une action concrète par étape, avec ses conditions dans la même chaîne. Aucun titre seul.',
    "Tu aides un dirigeant ou un manager à formaliser un processus d'entreprise à partir d'un document qu'il fournit.",
    "Reprends uniquement ce que dit le document : n'invente aucune étape, aucun seuil, aucune personne. S'il manque une information, laisse-la de côté.",
    'Les étapes sont ordonnées et courtes. Les règles sont atomiques et vérifiables dans un mail ou un document ; "critical" seulement pour ce que le document rend obligatoire.',
    'Les conditions restent simples (« au-delà de 2 500 € HT… »).',
    `Réponds uniquement en JSON valide : ${JSON_SHAPE}.`,
  ].join(' ');
  const user = [
    topic?.trim() ? `Sujet indiqué par l'utilisateur : ${topic.trim()}` : '',
    parentBlock(parentTitle, parentRules),
    catalogBlock(catalog),
    `Document${documentName ? ` « ${documentName} »` : ''} :\n${text}`,
  ].filter(Boolean).join('\n\n');

  try {
    const parsed = tryParseJson(await collectLlmText(llm, system, user, signal));
    if (!parsed) return fallback;
    const merged = mergeModelOutput(fallback, parsed, {
      catalogIds: new Set(catalog.map((p) => p.id)),
      forcedDepartment,
      rulePrefix,
    });
    return { ...merged, targetRoles: departmentRoles(merged.department) };
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Affinage par conversation
// ---------------------------------------------------------------------------

export class LlmUnavailableError extends Error {
  constructor() {
    super('llm_unavailable');
  }
}

/** Applique une consigne écrite (« ajoute qu'on appelle le client avant ») et renvoie la version reformulée complète. */
export async function refineProcess({
  process,
  instruction,
  llm,
  signal,
  catalog = [],
  parentTitle,
  parentRules,
  forcedDepartment,
  departmentRoles,
}: {
  process: ProcessRecord;
  instruction: string;
  llm?: LlmClient;
  signal?: AbortSignal;
  catalog?: readonly ProcessRecord[];
  parentTitle?: string;
  parentRules?: readonly EffectiveProcessRule[];
  forcedDepartment?: string;
  departmentRoles: (department: string) => string[];
}): Promise<{ process: ProcessRecord; changes: string[] }> {
  if (!llm) throw new LlmUnavailableError();

  const current = {
    title: process.title,
    department: process.department,
    summary: process.summary,
    trigger: process.trigger ?? '',
    steps: process.steps,
    rules: process.rules,
    appliesTo: process.appliesTo,
    calls: process.calls,
  };
  const system = [
    'Écris les champs en texte brut, sans Markdown, puces ou numérotation. Une action concrète par étape, avec ses conditions dans la même chaîne. Aucun titre seul.',
    "Tu modifies un processus d'entreprise selon la consigne de son responsable.",
    "Change uniquement ce que demande la consigne et garde tout le reste tel quel, y compris l'\"id\" des règles conservées.",
    'Si la consigne est ambiguë, applique l\'interprétation la plus prudente et dis-le dans "changes".',
    `Réponds uniquement en JSON valide : ${JSON_SHAPE.slice(0, -1)},"changes":["ce qui a changé, une phrase par modification"]}.`,
  ].join(' ');
  const user = [
    parentBlock(parentTitle, parentRules),
    catalogBlock(catalog, process.id),
    `Processus actuel :\n${JSON.stringify(current, null, 2)}`,
    `Consigne : ${instruction.trim()}`,
  ].filter(Boolean).join('\n\n');

  // Panne réseau ou réponse illisible : même issue que l'absence de modèle (503 côté route).
  const raw = await collectLlmText(llm, system, user, signal).catch(() => '');
  const parsed = tryParseJson(raw);
  if (!parsed) throw new LlmUnavailableError();

  const merged = mergeModelOutput(process, parsed, {
    catalogIds: new Set(catalog.map((p) => p.id)),
    forcedDepartment,
    rulePrefix: `rule-${Date.now()}-${randomUUID().slice(0, 6)}`,
  });
  const changes = strList(parsed['changes'], 20, 300) ?? [];
  return {
    process: {
      ...merged,
      status: 'draft',
      targetRoles: departmentRoles(merged.department),
      updatedAt: new Date().toISOString(),
    },
    changes,
  };
}

// ---------------------------------------------------------------------------
// Conflits avec les processus validés
// ---------------------------------------------------------------------------

function scopeTokens(proc: ProcessRecord): Set<string> {
  return tokenizeKeywords([proc.title, proc.trigger ?? '', proc.appliesTo.description, proc.appliesTo.keywords.join(' ')].join(' '));
}

/** Processus validés qui recoupent celui-ci (hors ses ancêtres, dont il hérite volontairement). */
function conflictCandidates(process: ProcessRecord, references: readonly ProcessRecord[], max = 3) {
  const lineage = new Set([process.id, ...processAncestors(process, references).map((p) => p.id)]);
  const mine = scopeTokens(process);
  return references
    .filter((ref) => !lineage.has(ref.id) && ref.parentId !== process.id)
    .map((ref) => ({ ref, shared: [...scopeTokens(ref)].filter((t) => mine.has(t)) }))
    .filter((c) => c.shared.length >= 2)
    .sort((a, b) => b.shared.length - a.shared.length)
    .slice(0, max);
}

/**
 * Signale, sans rien bloquer, les processus validés que celui-ci recoupe ou contredit.
 * Sans modèle (ou s'il échoue), on signale seulement les recoupements de mots-clés.
 */
export async function detectProcessConflicts({
  process,
  references,
  llm,
  signal,
}: {
  process: ProcessRecord;
  references: readonly ProcessRecord[];
  llm?: LlmClient;
  signal?: AbortSignal;
}): Promise<ProcessConflict[]> {
  const candidates = conflictCandidates(process, references);
  if (candidates.length === 0) return [];

  const heuristic = candidates.map(({ ref, shared }): ProcessConflict => ({
    processId: ref.id,
    title: ref.title,
    kind: 'overlap',
    explanation: `Même périmètre probable (mots communs : ${shared.slice(0, 5).join(', ')}).`,
  }));
  if (!llm) return heuristic;

  const describe = (p: ProcessRecord) => [
    `[${p.id}] ${p.title} (${p.department})`,
    p.trigger ? `Déclencheur : ${p.trigger}` : '',
    `Étapes : ${p.steps.join(' | ')}`,
    `Règles : ${p.rules.map((r) => r.text).join(' | ')}`,
  ].filter(Boolean).join('\n');

  try {
    const parsed = tryParseJson(await collectLlmText(
      llm,
      'Tu compares un nouveau processus à des processus déjà validés. "contradiction" : les deux ne peuvent pas être suivis en même temps (seuils, validateurs ou ordre incompatibles). "overlap" : ils couvrent la même situation sans se contredire. Ignore les processus sans rapport. Réponds uniquement en JSON valide : {"conflicts":[{"processId":"...","kind":"overlap|contradiction","explanation":"une phrase en français"}]}.',
      [`Nouveau processus :\n${describe(process)}`, 'Processus validés :', ...candidates.map((c) => describe(c.ref))].join('\n\n'),
      signal,
    ));
    if (!parsed || !Array.isArray(parsed['conflicts'])) return heuristic;
    const byId = new Map(candidates.map((c) => [c.ref.id, c.ref]));
    const conflicts: ProcessConflict[] = [];
    for (const item of parsed['conflicts']) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, unknown>;
      const ref = typeof raw['processId'] === 'string' ? byId.get(raw['processId']) : undefined;
      if (!ref || conflicts.some((c) => c.processId === ref.id)) continue;
      conflicts.push({
        processId: ref.id,
        title: ref.title,
        kind: raw['kind'] === 'contradiction' ? 'contradiction' : 'overlap',
        explanation: str(raw['explanation'], 300) ?? 'Recoupement avec un processus validé.',
      });
    }
    return conflicts;
  } catch {
    return heuristic;
  }
}

// ---------------------------------------------------------------------------
// Recherche pour le chatbot
// ---------------------------------------------------------------------------

/** Processus de référence les plus proches d'une question (« comment je fais un devis ? »). */
export function searchProcesses(query: string, references: readonly ProcessRecord[], max = 3): ProcessRecord[] {
  const wanted = tokenizeKeywords(query);
  if (wanted.size === 0) return [];
  const score = (tokens: Set<string>, weight: number) => [...tokens].filter((t) => wanted.has(t)).length * weight;
  return references
    .map((proc) => ({
      proc,
      score:
        score(tokenizeKeywords(proc.title), 3) +
        score(tokenizeKeywords(proc.appliesTo.keywords.join(' ')), 3) +
        score(tokenizeKeywords(proc.trigger ?? ''), 2) +
        score(tokenizeKeywords(`${proc.appliesTo.description} ${proc.summary} ${proc.department}`), 1) +
        score(tokenizeKeywords(proc.steps.join(' ')), 1),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((entry) => entry.proc);
}

/** Fiche texte d'un processus validé pour le modèle : étapes, règles (héritées comprises), processus appelés. */
export function formatProcessForAgent(proc: ProcessRecord, references: readonly ProcessRecord[]): string {
  const byId = new Map(references.map((p) => [p.id, p]));
  const rules = effectiveRules(proc, references);
  const called = proc.calls.map((id) => byId.get(id)).filter((p): p is ProcessRecord => Boolean(p));
  return [
    `## ${proc.title} (processus validé, version ${proc.version || 1}, ${proc.department})`,
    proc.trigger ? `Quand : ${proc.trigger}` : '',
    proc.summary,
    'Étapes :',
    ...proc.steps.map((s, i) => `${i + 1}. ${s}`),
    rules.length > 0 ? 'Règles à respecter :' : '',
    ...rules.map((r) => `- ${r.severity === 'critical' ? '[obligatoire] ' : ''}${r.text}${r.fromProcessTitle ? ` (héritée de « ${r.fromProcessTitle} »)` : ''}`),
    called.length > 0 ? `Processus appelés : ${called.map((p) => `« ${p.title} »`).join(', ')}` : '',
    `Responsable : ${proc.owner}${proc.validatedBy ? ` · validé par ${proc.validatedBy}` : ''}`,
  ].filter(Boolean).join('\n');
}

/** Réponse de l'outil `search_processes` du chatbot : fiches des processus validés les plus proches. Ouvert à tous. */
export async function lookupProcesses(governance: GovernanceStore, query: string): Promise<string> {
  const refs = referenceProcesses(await governance.listProcesses(), await governance.latestProcessVersions());
  const found = searchProcesses(query, refs);
  if (found.length === 0) return 'Aucun processus validé ne correspond à cette demande.';
  return found.map((p) => formatProcessForAgent(p, refs)).join('\n\n');
}
