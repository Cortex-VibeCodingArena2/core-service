import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

export const coreEnv = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3003),
  STORE: z.enum(['postgres', 'memory']).default('postgres'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  INTERNAL_TOKEN: z.string().min(32, 'INTERNAL_TOKEN must be at least 32 characters'),
  EMBEDDING_MODEL: z.string().min(1).default('Xenova/multilingual-e5-small'),
  EMBEDDING_DIM: z.coerce.number().int().positive().default(384),
  MODELS_DIR: z.string().min(1).default('.cache/models'),
  EMBEDDING_OFFLINE: bool,
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().optional(),
}).superRefine((env, ctx) => {
  if (env.STORE === 'postgres' && !env.DATABASE_URL) {
    ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'DATABASE_URL is required when STORE=postgres' });
  }
});

export type CoreEnv = z.infer<typeof coreEnv>;
