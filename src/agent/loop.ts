import { getCachedAnswer, setCachedAnswer, type CachedSource } from '../cache/answers.js';
import { recordChatRequest, recordLlmUsage } from '../cache/stats.js';
import { isSkillName, loadSkillContent } from '../skills/index.js';
import { assembleContext, type HistoryMessage, type NumberedPassage } from './context.js';
import { SourceRegistry, TOOL_DEFS, runTool } from './tools.js';
import type { ChatMessage, LlmClient, LookupProcesses, SearchKnowledge, ToolCall, Usage, UserProfile } from './types.js';

// Boucle unique de l'agent : un appel au modèle, les outils qu'il demande, et on recommence
// jusqu'à une réponse sans appel d'outil (au plus MAX_TOOL_ROUNDS tours).

export const MAX_TOOL_ROUNDS = 6;
// Passages préchargés par corpus : le juridique ne doit jamais être évincé par l'interne, et inversement.
const PREFETCH_K = 4;
const LEGAL_QUESTION = /\b(rgpd|cnil|ai act|dpo|donn[ée]es personnelles|conformit[ée]|code du travail|violation de donn[ée]es)\b/i;

export type AgentEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool'; name: string; arguments: string; summary: string }
  | {
    type: 'done';
    answer: string;
    sources: CachedSource[];
    skills: string[];
    cached: boolean;
    usage: Usage & { llmCalls: number; savedTokens: number };
  };

export type AgentInput = {
  message: string;
  history: HistoryMessage[];
  skills: string[]; // skills déjà chargés dans les tours précédents (renvoyés par l'événement `done`)
  profile: UserProfile;
  llm: LlmClient;
  search: SearchKnowledge;
  processes?: LookupProcesses;
  signal?: AbortSignal;
};

const toSource = (p: NumberedPassage): CachedSource => ({
  id: p.id, documentKey: p.documentKey, title: p.title, url: p.url,
  contentType: p.contentType, author: p.author, timestamp: p.timestamp, metadata: p.metadata,
});

/** Découpe une réponse en cache en petits morceaux, pour garder un rendu en streaming côté front. */
function* chunkText(text: string, size = 24): Generator<string> {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

export async function* runAgent(input: AgentInput): AsyncGenerator<AgentEvent> {
  const user = { id: input.profile.id, email: input.profile.email, domain: input.profile.domain, role: input.profile.role };
  // Le cache de réponses ne sert que pour une question posée hors conversation :
  // avec un historique, la même phrase peut appeler une autre réponse.
  const cacheable = input.history.length === 0;

  if (cacheable) {
    const hit = getCachedAnswer(input.message, user);
    if (hit) {
      recordChatRequest('hit', hit.usage);
      for (const piece of chunkText(hit.answer)) yield { type: 'delta', text: piece };
      yield {
        type: 'done', answer: hit.answer, sources: hit.sources, skills: hit.skills, cached: true,
        usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, llmCalls: 0, savedTokens: hit.usage.promptTokens + hit.usage.completionTokens },
      };
      return;
    }
  }

  // Skills des tours précédents : ils rejoignent le préfixe stable (point 3), dans l'ordre de chargement.
  const loadedSkills = new Set<string>();
  const skillBlocks: { name: string; content: string }[] = [];
  // Routage déterministe : une question juridique charge toujours le skill conformite, même quand
  // l'historique pousse le modèle à répondre sans outil.
  const requested = [...input.skills, ...(LEGAL_QUESTION.test(input.message) ? ['conformite'] : [])];
  for (const name of requested) {
    if (!isSkillName(name) || loadedSkills.has(name)) continue;
    loadedSkills.add(name);
    skillBlocks.push({ name, content: await loadSkillContent(name) });
  }

  // Passages pour la question courante (point 5) : une première recherche évite un tour d'outil.
  const sources = new SourceRegistry();
  const [internalHits, legalHits] = await Promise.all([
    input.search({ query: input.message, user, k: PREFETCH_K, filters: { corpus: 'internal' } }),
    input.search({ query: input.message, user, k: PREFETCH_K, filters: { corpus: 'legal' } }),
  ]);
  const passages = sources.add([...internalHits, ...legalHits]);

  const context = assembleContext({ loadedSkills: skillBlocks, profile: input.profile, passages, history: input.history, userMessage: input.message });
  const messages: ChatMessage[] = [...context.messages];
  const total = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, llmCalls: 0 };
  let answer = '';

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    const lastRound = round === MAX_TOOL_ROUNDS;
    let text = '';
    let calls: ToolCall[] = [];
    for await (const chunk of input.llm.stream({
      messages, tools: lastRound ? [] : TOOL_DEFS, promptCacheKey: context.promptCacheKey, ...(input.signal ? { signal: input.signal } : {}),
    })) {
      if (chunk.type === 'text') {
        text += chunk.text;
        yield { type: 'delta', text: chunk.text };
      } else if (chunk.type === 'tool_calls') {
        calls = chunk.calls;
      } else {
        recordLlmUsage(chunk.usage);
        total.promptTokens += chunk.usage.promptTokens;
        total.completionTokens += chunk.usage.completionTokens;
        total.cachedTokens += chunk.usage.cachedTokens;
        total.llmCalls += 1;
      }
    }
    answer += text;
    if (calls.length === 0) break;
    if (text) answer += '\n\n';

    messages.push({ role: 'assistant', content: text, tool_calls: calls });
    for (const call of calls) {
      const result = await runTool(call.function.name, call.function.arguments, { user, search: input.search, processes: input.processes, sources, loadedSkills });
      yield { type: 'tool', name: call.function.name, arguments: call.function.arguments, summary: result.summary };
      messages.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: result.content });
    }
  }

  answer = answer.trim();
  const cited = sources.cited(answer).map(toSource);
  const skills = [...loadedSkills];
  if (cacheable) {
    recordChatRequest('miss');
    if (answer && cited.length > 0) {
      setCachedAnswer(input.message, user, {
        answer, sources: cited, skills, createdAt: Date.now(),
        usage: { promptTokens: total.promptTokens, completionTokens: total.completionTokens, cachedTokens: total.cachedTokens },
      });
    }
  } else {
    recordChatRequest('miss');
  }
  yield { type: 'done', answer, sources: cited, skills, cached: false, usage: { ...total, savedTokens: total.cachedTokens } };
}
