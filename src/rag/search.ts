import type { Embedder } from './embed.js';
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
 * Recherche hybride (vectorielle + plein texte, fusion RRF), filtrée par droits dans la requête.
 * Fourni à l'agent (outil search_knowledge).
 */
export function createSearchKnowledge(store: KnowledgeStore, embedder: Embedder): SearchKnowledge {
  return async ({ query, user, k = 8, filters }) => {
    const text = query.trim();
    if (!text) return [];
    const embedding = await embedder.embedQuery(text);
    return store.search({ text, embedding, user, k: Math.min(Math.max(1, k), 50), filters });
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
