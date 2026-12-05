import { rrf } from '../rrf.js';
import { canRead, type ChunkInput, type Corpus, type KnowledgeStore, type Passage, type SearchQuery, type StoredDocument } from '../types.js';

const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);
const words = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]{2,}/g) ?? [];

/** Stockage en mémoire : tests unitaires et démo hors-ligne (pas d'index, recherche linéaire). */
export class MemoryKnowledgeStore implements KnowledgeStore {
  private docs = new Map<string, StoredDocument>();
  private chunks = new Map<string, ChunkInput[]>();

  async getDocument(key: string) {
    const d = this.docs.get(key);
    return d ? structuredClone(d) : null;
  }

  async saveDocument(doc: StoredDocument, chunks: ChunkInput[] | null) {
    this.docs.set(doc.documentKey, structuredClone(doc));
    if (chunks) this.chunks.set(doc.documentKey, chunks);
  }

  async deleteDocument(key: string) {
    this.chunks.delete(key);
    return this.docs.delete(key);
  }

  async listDocuments(filters?: { corpus?: Corpus }) {
    return [...this.docs.values()]
      .filter((doc) => {
        if (filters?.corpus === 'legal') return doc.contentType === 'regulation';
        if (filters?.corpus === 'internal') return doc.contentType !== 'regulation';
        return true;
      })
      .map((doc) => structuredClone(doc));
  }

  async search({ text, embedding, embeddingModel, minSimilarity, user, k, filters }: SearchQuery): Promise<Passage[]> {
    const rows: { id: string; doc: StoredDocument; chunk: ChunkInput }[] = [];
    for (const doc of this.docs.values()) {
      if (doc.embeddingModel !== embeddingModel) continue;
      if (filters?.corpus === 'legal' && doc.contentType !== 'regulation') continue;
      if (filters?.corpus === 'internal' && doc.contentType === 'regulation') continue;
      if (!canRead(doc, user)) continue;
      if (filters?.connector && doc.connector !== filters.connector) continue;
      if (filters?.contentType?.length && !filters.contentType.includes(doc.contentType)) continue;
      if (filters?.law && doc.metadata.law !== filters.law) continue;
      for (const chunk of this.chunks.get(doc.documentKey) ?? []) rows.push({ id: `${doc.documentKey}#${chunk.position}`, doc, chunk });
    }
    const q = new Set(words(text));
    const vector = rows
      .map((r) => ({ r, sim: cosine(r.chunk.embedding, embedding) }))
      .filter((x) => x.sim >= minSimilarity)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, 50)
      .map((x) => x.r);
    const lexical = rows
      .map((r) => ({ r, hits: words(r.chunk.text).filter((w) => q.has(w)).length }))
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 50)
      .map((x) => x.r);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return rrf([vector.map((r) => r.id), lexical.map((r) => r.id)])
      .sort(([idA, scoreA], [idB, scoreB]) => scoreB - scoreA || idA.localeCompare(idB))
      .slice(0, k)
      .map(([id, score]) => {
        const { doc, chunk } = byId.get(id)!;
        return {
          documentKey: doc.documentKey, title: doc.title, url: doc.url, excerpt: chunk.text, score,
          contentType: doc.contentType, author: doc.authorName ?? doc.authorEmail, timestamp: doc.timestamp, metadata: doc.metadata,
        };
      });
  }

  async stats() {
    const corpora: Record<string, { documents: number; chunks: number }> = {};
    let totalChunks = 0;
    for (const doc of this.docs.values()) {
      const chunkCount = (this.chunks.get(doc.documentKey) ?? []).length;
      totalChunks += chunkCount;
      const entry = corpora[doc.connector] ?? { documents: 0, chunks: 0 };
      entry.documents += 1;
      entry.chunks += chunkCount;
      corpora[doc.connector] = entry;
    }
    return { documents: this.docs.size, chunks: totalChunks, corpora };
  }

  async ping() {}
  async close() {}
}
