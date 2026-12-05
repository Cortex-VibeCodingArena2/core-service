import type { UserIdentity } from '../agent/types.js';

// Cache de réponses (niveau 2). En mémoire : suffisant pour le hackathon, perdu au redémarrage.
// Clé = question normalisée + droits de l'utilisateur : deux personnes qui n'ont pas accès aux
// mêmes documents n'obtiennent jamais la réponse l'une de l'autre.

export type CachedSource = {
  id: string; // étiquette citée dans la réponse, ex. "S1"
  documentKey: string;
  title: string | null;
  url: string | null;
  contentType: string;
  author: string | null;
  timestamp: string;
  metadata: Record<string, unknown>;
};

export type CachedAnswer = {
  answer: string;
  sources: CachedSource[];
  skills: string[];
  // Tokens qu'il a fallu pour produire la réponse : ce que chaque réutilisation économise.
  usage: { promptTokens: number; completionTokens: number; cachedTokens: number };
  createdAt: number;
};

const STOPWORDS = new Set([
  'a', 'au', 'aux', 'avec', 'c', 'ce', 'ces', 'd', 'de', 'des', 'du', 'en', 'est', 'et', 'il', 'ils',
  'j', 'je', 'l', 'la', 'le', 'les', 'leur', 'ma', 'me', 'mes', 'moi', 'mon', 'n', 'ne', 'nos', 'notre',
  'nous', 'on', 'ou', 'par', 'pas', 'pour', 'qu', 'que', 'qui', 's', 'sa', 'se', 'ses', 'son', 'sur',
  't', 'ta', 'te', 'tes', 'toi', 'ton', 'tu', 'un', 'une', 'vos', 'votre', 'vous', 'y', 'est-ce',
  'svp', 'stp', 'merci', 'bonjour', 'salut',
]);

/** Casse, accents, ponctuation, espaces et mots vides retirés ; l'ordre des mots est conservé. */
export function normalizeQuestion(question: string): string {
  return question
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((word) => word.length > 0 && !STOPWORDS.has(word))
    .join(' ');
}

export function answerCacheKey(question: string, user: UserIdentity): string {
  return JSON.stringify([
    user.id,
    (user.role ?? '').trim().toLowerCase(),
    user.email.toLowerCase(),
    user.domain.toLowerCase(),
    normalizeQuestion(question),
  ]);
}

const entries = new Map<string, CachedAnswer>();
let ttlMs = 3_600_000;
let maxEntries = 500;

export function configureAnswerCache(options: { ttlSeconds?: number; maxEntries?: number }): void {
  if (options.ttlSeconds !== undefined) ttlMs = options.ttlSeconds * 1000;
  if (options.maxEntries !== undefined) maxEntries = Math.max(1, options.maxEntries);
}

function pruneExpired(now: number): void {
  for (const [key, entry] of entries) {
    if (now - entry.createdAt > ttlMs) entries.delete(key);
  }
}

export function getCachedAnswer(question: string, user: UserIdentity, now = Date.now()): CachedAnswer | undefined {
  const key = answerCacheKey(question, user);
  const entry = entries.get(key);
  if (entry === undefined) return undefined;
  if (now - entry.createdAt > ttlMs) {
    entries.delete(key);
    return undefined;
  }
  return entry;
}

export function setCachedAnswer(question: string, user: UserIdentity, answer: CachedAnswer): void {
  if (normalizeQuestion(question) === '') return;
  const key = answerCacheKey(question, user);
  entries.delete(key);
  if (entries.size >= maxEntries) pruneExpired(answer.createdAt);
  while (entries.size >= maxEntries) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  entries.set(key, answer);
}

/**
 * Appelée par le RAG après chaque lot d'ingestion : vide toutes les réponses qui citent
 * un document modifié ou supprimé.
 */
export async function onDocumentsChanged(documentKeys: string[]): Promise<void> {
  if (documentKeys.length === 0) return;
  const changed = new Set(documentKeys);
  for (const [key, entry] of entries) {
    if (entry.sources.some((source) => changed.has(source.documentKey))) entries.delete(key);
  }
}

export function answerCacheSize(): number {
  return entries.size;
}

export function clearAnswerCache(): void {
  entries.clear();
}
