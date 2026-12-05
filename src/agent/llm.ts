import type { CoreEnv } from '../env.js';
import { createFakeLlm } from './fake-llm.js';
import { createMistralClient } from './mistral.js';
import type { LlmClient } from './types.js';

export type LlmProvider = 'mistral' | 'fake';

/** Mistral si une clé est fournie, sinon le modèle factice (LLM_PROVIDER force le choix). */
export function resolveProvider(env: Pick<CoreEnv, 'LLM_PROVIDER' | 'LLM_API_KEY'>): LlmProvider {
  return env.LLM_PROVIDER ?? (env.LLM_API_KEY ? 'mistral' : 'fake');
}

export function createLlm(env: CoreEnv): LlmClient {
  if (resolveProvider(env) === 'fake') return createFakeLlm();
  if (!env.LLM_API_KEY) throw new Error('LLM_PROVIDER=mistral exige LLM_API_KEY');
  return createMistralClient({ apiKey: env.LLM_API_KEY, model: env.LLM_MODEL, baseUrl: env.LLM_BASE_URL });
}
