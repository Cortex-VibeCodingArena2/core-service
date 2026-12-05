import { sql } from 'drizzle-orm';
import type { RagDb } from '../db/index.js';
import type { Embedder } from './embed.js';
import { getRagRuntime } from './runtime.js';

export type SearchInput = {
  query: string;
  user: { id: string; email: string; domain: string };
  k?: number;
  filters?: { connector?: string; contentType?: string[]; law?: string };
};

export type Passage = {
  documentKey: string;
  title: string | null;
  url: string | null;
  excerpt: string;
  score: number;
  contentType: string;
  author: string | null;
  timestamp: string;
  metadata: Record<string, unknown>;
};

type PassageRow = Omit<Passage, 'timestamp'> & { timestamp: Date | string };

export function createSearchKnowledge(db: RagDb, embedder: Embedder) {
  return async function search(input: SearchInput): Promise<Passage[]> {
    const query = input.query.trim();
    const k = input.k ?? 8;
    if (!Number.isSafeInteger(k) || k < 1) throw new RangeError('k must be a positive integer');
    if (!query) return [];

    const [embedding] = await embedder.embed([query], 'query');
    if (!embedding) throw new Error('Missing query embedding');
    const vector = embedding.some((value) => value !== 0) ? JSON.stringify(embedding) : null;
    const email = input.user.email.trim().toLowerCase();
    const domain = input.user.domain.trim().toLowerCase();
    const { connector, law, contentType } = input.filters ?? {};
    const types = contentType ? JSON.stringify(contentType) : null;
    const limit = Math.max(k, 40);

    const result = await db.execute(sql<PassageRow>`
      with input as (
        select websearch_to_tsquery('french', ${query}) as query, ${vector}::vector as embedding
      ),
      permitted as (
        select d.document_key, d.embedding_model
        from documents d
        where exists (
          select 1 from document_permissions p
          where p.document_key = d.document_key and (
            p.visibility = 'public'
            or (p.visibility = 'domain' and p.domain = nullif(${domain}, ''))
            or nullif(${email}, '') = any (p.read_emails)
            or nullif(${input.user.id}, '') = any (p.read_users)
          )
        )
        and (${connector ?? null}::text is null or d.connector = ${connector ?? null})
        and (${types}::jsonb is null or d.content_type in (select jsonb_array_elements_text(${types}::jsonb)))
        and (${law ?? null}::text is null or d.metadata->>'law' = ${law ?? null})
      ),
      vector_hits as (
        select c.document_key, c.position, c.embedding <=> input.embedding as distance
        from chunks c join permitted p using (document_key) cross join input
        where input.embedding is not null and p.embedding_model = ${embedder.model}
          and c.embedding <=> input.embedding < ${1 - embedder.minSimilarity}::float8
        order by c.embedding <=> input.embedding, c.document_key, c.position
        limit ${limit}
      ),
      text_hits as (
        select c.document_key, c.position, ts_rank_cd(c.tsv, input.query) as rank
        from chunks c join permitted p using (document_key) cross join input
        where c.tsv @@ input.query
        order by rank desc, c.document_key, c.position
        limit ${limit}
      ),
      fused as (
        select document_key, position, sum(score)::float8 as score
        from (
          select document_key, position, 1.0 / (60 + row_number() over (order by distance, document_key, position)) as score
          from vector_hits
          union all
          select document_key, position, 1.0 / (60 + row_number() over (order by rank desc, document_key, position)) as score
          from text_hits
        ) ranked
        group by document_key, position
      )
      select d.document_key as "documentKey", d.title, d.url, c.excerpt, f.score,
             d.content_type as "contentType", coalesce(d.author_name, d.author_email) as author,
             d.timestamp, d.metadata
      from fused f
      join chunks c using (document_key, position)
      join documents d using (document_key)
      order by f.score desc, f.document_key, f.position
      limit ${k}
    `) as { rows: PassageRow[] };
    return result.rows.map((row) => ({ ...row, timestamp: new Date(row.timestamp).toISOString() }));
  };
}

export async function searchKnowledge(input: SearchInput): Promise<Passage[]> {
  if (!input.query.trim()) return [];
  const { db, embedder } = await getRagRuntime();
  return createSearchKnowledge(db, embedder)(input);
}
