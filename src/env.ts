import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const optionalSecret = z.string().trim().min(1).optional().catch(undefined);

export const coreEnv = z.object({
  HOST: z.enum(['0.0.0.0', '127.0.0.1']).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3003),
  STORE: z.enum(['postgres', 'memory']).default('postgres'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  INTERNAL_TOKEN: z.string().min(32, 'INTERNAL_TOKEN must be at least 32 characters'),
  // RAG
  EMBEDDING_PROVIDER: z.enum(['local', 'fake']).default('local'),
  EMBEDDING_MODEL: z.string().min(1).default('Xenova/multilingual-e5-small'),
  EMBEDDING_DIM: z.coerce.number().int().positive().default(384),
  EMBEDDING_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.25),
  MODELS_DIR: z.string().min(1).default('.cache/models'),
  EMBEDDING_OFFLINE: bool,
  // `real` utilise src/rag/search.ts ; `fake` sert les passages de démo en dur sans base ni modèle.
  RAG_MODE: z.enum(['fake', 'real']).default('real'),
  // Agent (Cerveau sur Mistral)
  LLM_PROVIDER: z.enum(['mistral', 'fake']).optional(), // défaut : mistral si LLM_API_KEY est présent, sinon fake
  LLM_API_KEY: optionalSecret,
  LLM_MODEL: z.string().min(1).default('mistral-medium-latest'),
  LLM_BASE_URL: z.url({ protocol: /^https?$/ }).default('https://api.mistral.ai/v1'),
  // Challenger (vérificateur indépendant sur OpenAI / clé Codex)
  CHALLENGER_PROVIDER: z.enum(['openai', 'fake']).optional(), // défaut : openai si OPENAI_API_KEY est présent, sinon fake
  OPENAI_API_KEY: optionalSecret,
  OPENAI_MODEL: z.string().min(1).default('gpt-4o-mini'),
  OPENAI_BASE_URL: z.url({ protocol: /^https?$/ }).default('https://api.openai.com/v1'),
  // Prix en euros par million de tokens, pour le skill `tresorier` (cache facturé à 10 % chez Mistral).
  LLM_PRICE_INPUT_PER_MTOK: z.coerce.number().nonnegative().default(0.4),
  LLM_PRICE_OUTPUT_PER_MTOK: z.coerce.number().nonnegative().default(2),
  LLM_PRICE_CACHED_RATIO: z.coerce.number().min(0).max(1).default(0.1),
  ANSWER_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
}).superRefine((env, ctx) => {
  if (env.STORE === 'postgres' && !env.DATABASE_URL) {
    ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'DATABASE_URL is required when STORE=postgres' });
  }
});

export type CoreEnv = z.infer<typeof coreEnv>;
