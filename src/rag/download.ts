import { createEmbedder } from './embed.js';
import { embeddingEnv } from '../env.js';

const env = embeddingEnv.parse({
  ...process.env,
  EMBEDDING_PROVIDER: 'local',
  EMBEDDING_OFFLINE: 'false',
});
const model = createEmbedder(env);
await model.embed(['Téléchargement du modèle'], 'query');
console.info(`Embedding model downloaded to ${env.MODELS_DIR}`);
