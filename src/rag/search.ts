import { readFile } from 'node:fs/promises';
import type { PGlite } from '@electric-sql/pglite';
import { demoEmbedding } from './embedding.ts';

type SearchInput = {
  query: string;
  user: { id: string; email: string; domain: string };
  k?: number;
  filters?: { connector?: string; contentType?: string[]; law?: string };
};

export type Passage = {
  documentKey: string;
  title: string;
  url: string;
  excerpt: string;
  score: number;
  contentType: string;
  author: string;
  timestamp: string;
  metadata: Record<string, unknown>;
};

const searchSql = await readFile(new URL('./search.sql', import.meta.url), 'utf8');

export function createSearchKnowledge(db: PGlite) {
  return async function searchKnowledge(input: SearchInput): Promise<Passage[]> {
    const query = input.query.trim();
    const k = input.k ?? 8;
    if (!Number.isInteger(k) || k < 1) throw new RangeError('k doit être un entier positif.');
    if (!query) return [];

    const { rows } = await db.query<Omit<Passage, 'timestamp'> & { timestamp: Date }>(
      searchSql, [
        query, input.user.id, input.user.email.toLowerCase(), input.user.domain.toLowerCase(),
        demoEmbedding(query), input.filters?.connector ?? null, input.filters?.contentType ?? null,
        input.filters?.law ?? null, k,
      ],
    );
    return rows.map((row) => ({ ...row, timestamp: row.timestamp.toISOString() }));
  };
}
