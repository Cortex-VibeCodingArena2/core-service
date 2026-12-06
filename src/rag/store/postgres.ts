import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { createReadWriteDb, type Db } from '../../db/index.js';
import { chunks, documents } from '../../db/schema.js';
import { RRF_K } from '../rrf.js';
import { type ChunkInput, type Corpus, effectiveAccess, type Grant, type KnowledgeStore, type Passage, type SearchQuery, type StoredDocument } from '../types.js';

const CANDIDATES = 50;
const toVector = (v: number[]) => `[${v.join(',')}]`;

function toStoredDocument(row: typeof documents.$inferSelect): StoredDocument {
  return {
    documentKey: row.documentKey,
    connector: row.connector,
    sourceTool: row.sourceTool,
    sourceId: row.sourceId,
    title: row.title,
    url: row.url,
    contentType: row.contentType as StoredDocument['contentType'],
    authorName: row.authorName,
    authorEmail: row.authorEmail,
    timestamp: new Date(row.timestamp).toISOString(),
    contentHash: row.contentHash,
    embeddingModel: row.embeddingModel,
    grants: row.grants as Record<string, Grant>,
    metadata: row.metadata,
  };
}

export class PostgresKnowledgeStore implements KnowledgeStore {
  private readonly pool;
  private readonly db: Db;
  private readonly readDb: Db;
  private readonly closePools: () => Promise<void>;

  constructor(connectionString: string, readConnectionString?: string) {
    const rw = createReadWriteDb(connectionString, readConnectionString);
    this.pool = rw.pool;
    this.db = rw.db;
    this.readDb = rw.readDb;
    this.closePools = rw.close;
  }

  async getDocument(key: string): Promise<StoredDocument | null> {
    const [row] = await this.db.select().from(documents).where(sql`${documents.documentKey} = ${key}`).limit(1);
    return row ? toStoredDocument(row) : null;
  }

  async listDocuments(filters?: { corpus?: Corpus }): Promise<StoredDocument[]> {
    const rows = filters?.corpus === 'legal'
      ? await this.readDb.select().from(documents).where(sql`${documents.contentType} = 'regulation'`)
      : filters?.corpus === 'internal'
        ? await this.readDb.select().from(documents).where(sql`${documents.contentType} <> 'regulation'`)
        : await this.readDb.select().from(documents);
    return rows.map(toStoredDocument);
  }

  async saveDocument(doc: StoredDocument, newChunks: ChunkInput[] | null) {
    const access = effectiveAccess(doc.grants);
    const values = {
      documentKey: doc.documentKey,
      connector: doc.connector,
      sourceTool: doc.sourceTool,
      sourceId: doc.sourceId,
      title: doc.title,
      url: doc.url,
      contentType: doc.contentType,
      authorName: doc.authorName,
      authorEmail: doc.authorEmail,
      timestamp: doc.timestamp,
      contentHash: doc.contentHash,
      embeddingModel: doc.embeddingModel,
      visibility: access.visibility,
      readEmails: access.readEmails,
      readUsers: access.readUsers,
      readRoles: access.readRoles,
      grants: doc.grants,
      metadata: doc.metadata,
      updatedAt: new Date(),
    };
    await this.db.transaction(async (tx) => {
      const { documentKey: _k, ...update } = values;
      await tx.insert(documents).values(values).onConflictDoUpdate({ target: documents.documentKey, set: update });
      if (!newChunks) return;
      await tx.delete(chunks).where(sql`${chunks.documentKey} = ${doc.documentKey}`);
      if (newChunks.length) {
        await tx.insert(chunks).values(newChunks.map((c) => ({
          documentKey: doc.documentKey,
          position: c.position,
          text: c.text,
          embedding: c.embedding,
        })));
      }
    });
  }

  async deleteDocument(key: string) {
    const rows = await this.db.delete(documents).where(sql`${documents.documentKey} = ${key}`).returning({ k: documents.documentKey });
    return rows.length > 0;
  }

  async withDocumentLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const lockKey = createHash('sha256').update(`doc:${key}`).digest().readBigInt64BE(0).toString();
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1::bigint)', [lockKey]);
      try {
        return await fn();
      } finally {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [lockKey]).catch(() => {});
      }
    } finally {
      client.release();
    }
  }

  /**
   * Hybride : top 50 vectoriel (HNSW, cosinus >= minSimilarity) + top 50 plein texte (tsvector french),
   * fusion RRF. Le filtre de droits (rôle + document) s'applique au corpus interne ; le juridique est public.
   */
  async search({ text, embedding, embeddingModel, minSimilarity, user, k, filters }: SearchQuery): Promise<Passage[]> {
    const email = user.email.trim().toLowerCase();
    const domain = user.domain.trim().toLowerCase();
    const role = (user.role ?? '').trim().toLowerCase();
    const conditions = [
      sql`d.embedding_model = ${embeddingModel}`,
      sql`(
        d.content_type = 'regulation'
        OR d.visibility = 'public'
        OR (d.visibility = 'domain' AND ${domain} <> '' AND split_part(d.author_email, '@', 2) = ${domain})
        OR (${email} <> '' AND ${email} = ANY (d.read_emails))
        OR (${user.id} <> '' AND ${user.id} = ANY (d.read_users))
        OR (${role} <> '' AND ${role} = ANY (d.read_roles))
      )`,
    ];
    if (filters?.corpus === 'legal') conditions.push(sql`d.content_type = 'regulation'`);
    if (filters?.corpus === 'internal') conditions.push(sql`d.content_type <> 'regulation'`);
    if (filters?.connector) conditions.push(sql`d.connector = ${filters.connector}`);
    if (filters?.contentType?.length) conditions.push(sql`d.content_type = ANY (${filters.contentType}::text[])`);
    if (filters?.law) conditions.push(sql`d.metadata->>'law' = ${filters.law}`);
    const where = sql.join(conditions, sql` AND `);
    const vector = toVector(embedding);
    const maxDistance = 1 - minSimilarity;

    const { rows } = await this.readDb.transaction(async (tx) => {
      // Le filtre de droits peut éliminer beaucoup de voisins : on élargit la recherche HNSW.
      await tx.execute(sql`SET LOCAL hnsw.ef_search = 200`);
      // hnsw.iterative_scan n'existe que depuis pgvector 0.8 : un SAVEPOINT évite d'avorter la transaction sur < 0.8.
      await tx.execute(sql`SAVEPOINT hnsw_iter`);
      try {
        await tx.execute(sql`SET LOCAL hnsw.iterative_scan = relaxed_order`);
        await tx.execute(sql`RELEASE SAVEPOINT hnsw_iter`);
      } catch {
        await tx.execute(sql`ROLLBACK TO SAVEPOINT hnsw_iter`);
      }
      return tx.execute<{
        document_key: string; title: string | null; url: string | null; text: string; score: number;
        content_type: string; author: string | null; timestamp: string; metadata: Record<string, unknown>;
      }>(sql`
        WITH q AS (SELECT ${vector}::vector AS v, websearch_to_tsquery('french', ${text}) AS ts),
        vec AS (
          SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> q.v) AS r
          FROM (
            SELECT c.id, c.embedding FROM chunks c JOIN documents d USING (document_key), q
            WHERE ${where} AND (c.embedding <=> q.v) <= ${maxDistance}::float8
            ORDER BY c.embedding <=> q.v
            LIMIT ${CANDIDATES}
          ) c, q
        ),
        lex AS (
          SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q.ts) DESC) AS r
          FROM (
            SELECT c.id, c.tsv FROM chunks c JOIN documents d USING (document_key), q
            WHERE c.tsv @@ q.ts AND ${where}
            ORDER BY ts_rank_cd(c.tsv, q.ts) DESC
            LIMIT ${CANDIDATES}
          ) c, q
        ),
        fused AS (
          SELECT id, sum(1.0 / (${RRF_K} + r)) AS score
          FROM (SELECT id, r FROM vec UNION ALL SELECT id, r FROM lex) x
          GROUP BY id
          ORDER BY score DESC
          LIMIT ${k}
        )
        SELECT d.document_key, d.title, d.url, c.text, f.score::float8 AS score, d.content_type,
               coalesce(d.author_name, d.author_email) AS author, d.timestamp, d.metadata
        FROM fused f JOIN chunks c ON c.id = f.id JOIN documents d ON d.document_key = c.document_key
        ORDER BY f.score DESC, d.document_key, c.position
      `);
    });

    return rows.map((r) => ({
      documentKey: r.document_key,
      title: r.title,
      url: r.url,
      excerpt: r.text,
      score: Number(r.score),
      contentType: r.content_type,
      author: r.author,
      timestamp: new Date(r.timestamp).toISOString(),
      metadata: r.metadata,
    }));
  }

  async stats() {
    const { rows } = await this.readDb.execute<{ connector: string; documents: number; chunks: number }>(sql`
      SELECT d.connector, count(DISTINCT d.document_key)::int AS documents, count(c.id)::int AS chunks
      FROM documents d LEFT JOIN chunks c ON c.document_key = d.document_key
      GROUP BY d.connector
    `);
    const corpora: Record<string, { documents: number; chunks: number }> = {};
    let totalDocuments = 0;
    let totalChunks = 0;
    for (const row of rows) {
      corpora[row.connector] = { documents: row.documents, chunks: row.chunks };
      totalDocuments += row.documents;
      totalChunks += row.chunks;
    }
    return { documents: totalDocuments, chunks: totalChunks, corpora };
  }

  async ping() {
    await this.db.execute(sql`SELECT 1`);
  }

  async close() {
    await this.closePools();
  }
}
