import type { LlmClient } from '../agent/types.js';

/** Extrait le premier objet JSON d'une réponse de modèle (tolère du texte autour). */
export function tryParseJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Concatène le texte d'une réponse de modèle sans outils. */
export async function collectLlmText(llm: LlmClient, system: string, userPrompt: string, signal?: AbortSignal): Promise<string> {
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

const KEYWORD_STOPWORDS = new Set([
  'les', 'des', 'une', 'par', 'sur', 'est', 'pas', 'que', 'qui', 'aux', 'ces', 'ses',
  'nos', 'vos', 'mon', 'ton', 'son', 'ete', 'ont', 'non', 'oui', 'car', 'ici', 'lui',
  'moi', 'toi', 'eux', 'dans', 'pour', 'avec', 'sans', 'tout', 'tous', 'toute', 'toutes',
  'cette', 'elle', 'vous', 'nous', 'leur', 'leurs', 'etre', 'avoir', 'fait', 'faire',
  'plus', 'moins', 'peut', 'doit', 'sont', 'sera', 'ainsi', 'avant', 'apres', 'entre',
  'sous', 'vers', 'chez', 'donc', 'mais', 'comme', 'aussi', 'bien', 'tres', 'encore',
  'dont', 'alors', 'depuis', 'hors', 'lors', 'puis', 'quel', 'quelle', 'selon', 'via',
]);

/** Mots significatifs d'un texte, sans accents ni mots vides, pluriel simple retiré. */
export function tokenizeKeywords(text: string): Set<string> {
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
