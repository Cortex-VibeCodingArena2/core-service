import { openRagDb } from '../db/index.js';
import { coreEnv } from '../env.js';
import { createEmbedder } from './embed.js';

async function openRuntime() {
  const env = coreEnv.parse(process.env);
  const database = await openRagDb(env);
  return { ...database, env, embedder: createEmbedder(env) };
}

let opening: ReturnType<typeof openRuntime> | undefined;

export function getRagRuntime() {
  opening ??= openRuntime().catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening;
}
