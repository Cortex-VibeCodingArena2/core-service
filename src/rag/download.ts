/** Télécharge le modèle d'embeddings dans MODELS_DIR, pour que la démo tourne hors ligne. */
import { E5Embedder } from './embed.js';

const model = process.env.EMBEDDING_MODEL ?? 'Xenova/multilingual-e5-small';
const dim = Number(process.env.EMBEDDING_DIM ?? 384);
const cacheDir = process.env.MODELS_DIR ?? '.cache/models';

const started = Date.now();
await new E5Embedder(model, dim, { cacheDir, offline: false }).warmup();
console.info(`${model} prêt dans ${cacheDir} (${Date.now() - started} ms)`);
