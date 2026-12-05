import { z } from 'zod';
import { EMBEDDING_DIM } from './db/schema.js';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

export const embeddingEnv = z.object({
  EMBEDDING_MODEL: z.string().min(1).default('Xenova/multilingual-e5-small'),
  EMBEDDING_DIM: z.coerce.number().pipe(z.literal(EMBEDDING_DIM)).default(EMBEDDING_DIM),
  EMBEDDING_PROVIDER: z.enum(['local', 'fake']).default('local'),
  MODELS_DIR: z.string().min(1).default('.cache/models'),
  EMBEDDING_OFFLINE: bool,
});

export const coreEnv = embeddingEnv.extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(3003),
  STORE: z.enum(['postgres', 'memory']).default('postgres'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  INTERNAL_TOKEN: z.string().min(32, 'INTERNAL_TOKEN must be at least 32 characters'),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().optional(),
}).superRefine((env, ctx) => {
  if (env.STORE === 'postgres' && !env.DATABASE_URL) {
    ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'DATABASE_URL is required when STORE=postgres' });
  }
});

export type CoreEnv = z.infer<typeof coreEnv>;
