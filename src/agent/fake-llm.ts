import { createHash } from 'node:crypto';
import { STABLE_PREFIX_END } from '../cache/prompt.js';
import type { ChatMessage, LlmChunk, LlmClient, LlmRequest, ToolCall } from './types.js';

// FACTICE : modèle scripté pour les tests et pour une démo sans clé Mistral (LLM_PROVIDER=fake).
// Il imite le comportement attendu : charger le skill adapté, puis répondre en citant les
// passages [Sn] présents dans le contexte. Il simule aussi le cache de prompt du fournisseur
// (préfixe déjà vu → tokens « servis par le cache », par blocs de 64).

const SKILL_HINTS: [RegExp, string][] = [
  [/\b(cv|rgpd|cnil|conserv|violation|donnees personnelles|ai act|conformit)/, 'conformite'],
  [/\b(tresor|seuil|projection|disponible|cloud|facture|depense)/, 'tresorier'],
  [/\b(budget|contradi|obsolet|a jour|fait foi)/, 'doc-drift'],
  [/\b(bus factor|depart|seul a|quitte|transfert|marc|sepa)/, 'bus-factor'],
  [/\b(doublon|double|charge|planning|tech-042)/, 'planification'],
  [/\b(arrivee|nouvel|onboarding|integration|qui decide|comment on|deploie)/, 'onboarding'],
];

const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

function pickSkill(question: string): string | undefined {
  const folded = fold(question);
  return SKILL_HINTS.find(([pattern]) => pattern.test(folded))?.[1];
}

/** Extrait les passages « [Sn] titre | … \n extrait » d'un texte de contexte ou de résultat d'outil. */
type FakePassage = { id: string; title: string; excerpt: string; legal: boolean };

function passagesIn(text: string): FakePassage[] {
  const found: FakePassage[] = [];
  for (const block of text.split(/\n(?=\[S\d+\] )/)) {
    const trimmed = block.trim();
    const prefix = /^\[(S\d+)\] /.exec(trimmed);
    const lineEnd = trimmed.indexOf('\n');
    if (!prefix || lineEnd < 0) continue;
    const header = trimmed.slice(prefix[0].length, lineEnd);
    const title = header.split('|', 1)[0]!.trim();
    const excerpt = trimmed.slice(lineEnd + 1).trim().split('\n\n', 1)[0]!.replace(/\s+/g, ' ');
    found.push({ id: prefix[1]!, title, excerpt, legal: header.includes('corpus : juridique') });
  }
  return found;
}

/** Question juridique (skill conformite) : les textes de loi passent avant les documents internes. */
export function rankFakePassages(passages: FakePassage[], skill: string | undefined): FakePassage[] {
  if (skill !== 'conformite') return passages;
  return [...passages.filter((p) => p.legal), ...passages.filter((p) => !p.legal)];
}

export const fakePassagesIn = passagesIn;

export function createFakeLlm(): LlmClient {
  const seenPrefixes = new Set<string>();
  return {
    async *stream(request: LlmRequest): AsyncGenerator<LlmChunk> {
      const messages = request.messages;
      const system = messages[0]?.role === 'system' ? messages[0].content : '';
      const prefix = system.split(STABLE_PREFIX_END)[0] ?? '';
      const prefixHash = createHash('sha256').update(prefix).digest('hex');
      const promptTokens = estimateTokens(messages.map((m) => m.content).join('\n'));
      const cachedTokens = seenPrefixes.has(prefixHash) ? Math.floor(estimateTokens(prefix) / 64) * 64 : 0;
      seenPrefixes.add(prefixHash);

      const lastUser = [...messages].reverse().find((m): m is Extract<ChatMessage, { role: 'user' }> => m.role === 'user');
      const question = lastUser?.content ?? '';
      const toolTurn = messages.at(-1)?.role === 'tool';
      const skill = pickSkill(question);
      const skillLoaded = (name: string) => system.includes(`## Skill ${name}\n`) || messages.some((m) => m.role === 'tool' && m.content.startsWith(`# Skill ${name}`));

      if (!toolTurn && request.tools.length > 0 && skill && !skillLoaded(skill)) {
        const call: ToolCall = { id: `call_fake${messages.length}`, type: 'function', function: { name: 'load_skill', arguments: JSON.stringify({ name: skill }) } };
        yield { type: 'tool_calls', calls: [call] };
        yield { type: 'usage', usage: { promptTokens, completionTokens: 12, cachedTokens } };
        return;
      }

      const passages = [system, ...messages.filter((m) => m.role === 'tool').map((m) => m.content)].flatMap(passagesIn);
      const top = rankFakePassages(passages, skill).slice(0, 3);
      const answer = top.length === 0
        ? "Je n'ai trouvé aucun document pertinent dans la base. Je te conseille de poser la question à la personne responsable du sujet."
        : [
          `Voici ce que disent les documents${skill ? ` (skill ${skill})` : ''} :`,
          ...top.map((p) => `- **${p.title}** : ${p.excerpt.length > 220 ? `${p.excerpt.slice(0, 217)}…` : p.excerpt} [${p.id}]`),
          '',
          '_Réponse générée par le modèle factice (LLM_PROVIDER=fake)._',
        ].join('\n');
      for (const word of answer.split(/(?<= )/)) yield { type: 'text', text: word };
      yield { type: 'usage', usage: { promptTokens, completionTokens: estimateTokens(answer), cachedTokens } };
    },
  };
}
