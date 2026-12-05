import type { Usage } from '../agent/types.js';

// Compteurs du cache, lus par le skill `tresorier` (outil get_cost_insights) et par GET /insights/costs.

export type Prices = { inputPerMTok: number; outputPerMTok: number; cachedRatio: number };

const counters = {
  llmCalls: 0,
  promptTokens: 0, // tokens d'entrée facturés par le fournisseur (cache compris)
  completionTokens: 0,
  promptCacheTokens: 0, // part des tokens d'entrée servie par le cache de prompt
  chatRequests: 0,
  answerCacheHits: 0,
  answerCacheMisses: 0,
  // Tokens qu'auraient coûté les réponses servies par le cache de réponses.
  answerCacheSavedPromptTokens: 0,
  answerCacheSavedCompletionTokens: 0,
};
let prices: Prices = { inputPerMTok: 0.4, outputPerMTok: 2, cachedRatio: 0.1 };
const since = new Date().toISOString();

export function configurePrices(next: Prices): void {
  prices = next;
}

export function recordLlmUsage(usage: Usage): void {
  counters.llmCalls += 1;
  counters.promptTokens += usage.promptTokens;
  counters.completionTokens += usage.completionTokens;
  counters.promptCacheTokens += usage.cachedTokens;
}

export function recordChatRequest(answerCache: 'hit' | 'miss', saved?: { promptTokens: number; completionTokens: number }): void {
  counters.chatRequests += 1;
  if (answerCache === 'hit') {
    counters.answerCacheHits += 1;
    counters.answerCacheSavedPromptTokens += saved?.promptTokens ?? 0;
    counters.answerCacheSavedCompletionTokens += saved?.completionTokens ?? 0;
  } else {
    counters.answerCacheMisses += 1;
  }
}

const eur = (tokens: number, perMTok: number) => (tokens / 1_000_000) * perMTok;
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export function getCostInsights() {
  const uncachedPrompt = counters.promptTokens - counters.promptCacheTokens;
  const spent =
    eur(uncachedPrompt, prices.inputPerMTok) +
    eur(counters.promptCacheTokens, prices.inputPerMTok * prices.cachedRatio) +
    eur(counters.completionTokens, prices.outputPerMTok);
  const promptCacheSaved = eur(counters.promptCacheTokens, prices.inputPerMTok * (1 - prices.cachedRatio));
  const answerCacheSaved =
    eur(counters.answerCacheSavedPromptTokens, prices.inputPerMTok) +
    eur(counters.answerCacheSavedCompletionTokens, prices.outputPerMTok);
  const answered = counters.answerCacheHits + counters.answerCacheMisses;
  return {
    since,
    currency: 'EUR',
    prices,
    tokens: {
      prompt: counters.promptTokens,
      completion: counters.completionTokens,
      servedByPromptCache: counters.promptCacheTokens,
      promptCacheHitRate: counters.promptTokens === 0 ? 0 : round(counters.promptCacheTokens / counters.promptTokens),
      savedByAnswerCache: counters.answerCacheSavedPromptTokens + counters.answerCacheSavedCompletionTokens,
    },
    requests: {
      chat: counters.chatRequests,
      llmCalls: counters.llmCalls,
      answeredFromCache: counters.answerCacheHits,
      answerCacheHitRate: answered === 0 ? 0 : round(counters.answerCacheHits / answered),
    },
    cost: {
      spent: round(spent),
      savedByPromptCache: round(promptCacheSaved),
      savedByAnswerCache: round(answerCacheSaved),
      wouldHaveSpent: round(spent + promptCacheSaved + answerCacheSaved),
    },
  };
}

export type CostInsights = ReturnType<typeof getCostInsights>;

export function resetStats(): void {
  for (const key of Object.keys(counters) as (keyof typeof counters)[]) counters[key] = 0;
}
