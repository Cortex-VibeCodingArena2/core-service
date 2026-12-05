import { HashEmbedder, type Embedder } from './embed.js';
import type { KnowledgeStore, Passage, SearchFilters, SearchUser } from './types.js';

export type { Passage } from './types.js';

export type SearchInput = {
  query: string;
  user: SearchUser;
  k?: number;
  filters?: SearchFilters;
};

export type SearchKnowledge = (input: SearchInput) => Promise<Passage[]>;

/**
 * Recherche hybride (vectorielle + plein texte, fusion RRF) sur un seul moteur à 2 corpus (`internal` et `legal`).
 * Le filtre de droits (rôle + document) s'applique dans la requête sur le corpus interne ; le corpus juridique est public.
 */
export function createSearchKnowledge(store: KnowledgeStore, embedder: Embedder, configuredMinSimilarity = 0.25): SearchKnowledge {
  const minSimilarity = embedder.model === HashEmbedder.model ? 0.01 : configuredMinSimilarity;
  return async ({ query, user, k = 8, filters }) => {
    const text = query.trim();
    if (!text) return [];
    const embedding = await embedder.embedQuery(text);
    return store.search({
      text,
      embedding,
      embeddingModel: embedder.model,
      minSimilarity,
      user,
      k: Math.min(Math.max(1, k), 50),
      filters,
    });
  };
}

let current: SearchKnowledge | null = null;

/** Branché au démarrage par index.ts. */
export function setSearchKnowledge(fn: SearchKnowledge) {
  current = fn;
}

/** Point d'entrée stable pour l'agent : `import { searchKnowledge } from '../rag/search.js'`. */
export function searchKnowledge(input: SearchInput): Promise<Passage[]> {
  if (!current) throw new Error('searchKnowledge is not initialised');
  return current(input);
}
