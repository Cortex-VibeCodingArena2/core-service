import { resolve } from 'node:path';
import { EMBEDDING_DIM } from '../db/schema.js';
import type { CoreEnv } from '../env.js';
import { demoEmbedding } from './embedding.js';

type Settings = Pick<CoreEnv, 'EMBEDDING_PROVIDER' | 'EMBEDDING_MODEL' | 'MODELS_DIR' | 'EMBEDDING_OFFLINE'>;

export type Embedder = {
  model: string;
  minSimilarity: number;
  embed(texts: string[], kind: 'query' | 'passage'): Promise<number[][]>;
};

async function loadModel(env: Settings) {
  const { pipeline } = await import('@huggingface/transformers');
  // Pass the cache path directly in offline mode, including the tokenizer metadata lookup.
  const modelPath = env.EMBEDDING_OFFLINE ? resolve(env.MODELS_DIR, env.EMBEDDING_MODEL) : env.EMBEDDING_MODEL;
  return pipeline('feature-extraction', modelPath, {
    cache_dir: env.MODELS_DIR,
    local_files_only: env.EMBEDDING_OFFLINE,
    dtype: 'q8',
    device: 'cpu',
  });
}

export const demoEmbedder: Embedder = {
  model: 'fake:hashed-words-v1',
  minSimilarity: 0.15,
  async embed(texts) { return texts.map(demoEmbedding); },
};

export function createEmbedder(env: Settings): Embedder {
  if (env.EMBEDDING_PROVIDER === 'fake') return demoEmbedder;
  let loading: ReturnType<typeof loadModel> | undefined;
  return {
    model: `local:${env.EMBEDDING_MODEL}`,
    minSimilarity: 0.75,
    async embed(texts, kind) {
      if (texts.length === 0) return [];
      loading ??= loadModel(env).catch((error: unknown) => {
        loading = undefined;
        throw error;
      });
      const model = await loading;
      const embeddings: number[][] = [];
      for (let start = 0; start < texts.length; start += 16) {
        const batch = texts.slice(start, start + 16).map((text) => `${kind}: ${text}`);
        const result = await model(batch, { pooling: 'mean', normalize: true });
        const values = result.tolist() as number[][];
        if (values.length !== batch.length || values.some((vector) => vector.length !== EMBEDDING_DIM)) {
          throw new Error(`The embedding model must return ${EMBEDDING_DIM} values per passage`);
        }
        embeddings.push(...values);
      }
      return embeddings;
    },
  };
}
