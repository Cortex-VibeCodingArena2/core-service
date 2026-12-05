import { fakeSearchKnowledge } from './fake-rag.js';
import type { SearchKnowledge } from './types.js';

// Bascule entre le faux RAG et le vrai : RAG_MODE=fake (défaut) ou RAG_MODE=real.
// Le vrai module est importé dynamiquement pour que ce code compile même tant que
// src/rag/search.ts (partie RAG) n'existe pas encore.
export async function resolveSearchKnowledge(mode: 'fake' | 'real'): Promise<SearchKnowledge> {
  if (mode === 'fake') return fakeSearchKnowledge;
  const specifier = '../rag/search.js';
  const module = (await import(specifier)) as { searchKnowledge?: SearchKnowledge };
  if (typeof module.searchKnowledge !== 'function') {
    throw new Error('RAG_MODE=real mais src/rag/search.ts n\'exporte pas searchKnowledge()');
  }
  return module.searchKnowledge;
}
