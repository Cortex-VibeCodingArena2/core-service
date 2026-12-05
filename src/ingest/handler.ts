import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { RagDb } from '../db/index.js';
import { chunks, documentPermissions, documents } from '../db/schema.js';
import { chunkContent } from '../rag/chunk.js';
import type { Embedder } from '../rag/embed.js';
import { documentKey, type IngestBatch } from './contract.js';

type OnDocumentsChanged = (keys: string[]) => Promise<void>;
const uniqueSorted = (values: string[]) => [...new Set(values.filter(Boolean))].sort();

export function createIngestHandler(db: RagDb, embedder: Embedder, onDocumentsChanged?: OnDocumentsChanged) {
  return async function ingest(batch: IngestBatch) {
    const changedKeys = new Set<string>();
    const result = await db.transaction(async (tx) => {
      // Serializes concurrent pushes while updating content and permissions together.
      await tx.execute(sql`select pg_advisory_xact_lock(3003, 1)`);
      const counts = { accepted: 0, unchanged: 0, deleted: 0 };
      for (const event of batch.events) {
        const key = documentKey(event);
        const contentHash = createHash('sha256')
          .update(JSON.stringify([event.content_type, event.title, event.content]))
          .digest('hex');
        const [current] = await tx.select({
          contentHash: documents.contentHash,
          embeddingModel: documents.embeddingModel,
          timestamp: documents.timestamp,
        }).from(documents).where(eq(documents.key, key));
        const timestamp = new Date(event.timestamp);
        let changedDocument = false;
        if (!current || timestamp >= current.timestamp) {
          const needsEmbedding = current?.contentHash !== contentHash || current.embeddingModel !== embedder.model;
          const values = {
            key, timestamp, contentHash,
            connector: event.connector, sourceTool: event.source_tool, sourceId: event.source_id,
            title: event.title, url: event.source_url, contentType: event.content_type,
            authorEmail: event.author.email?.trim().toLowerCase() || null,
            authorName: event.author.name, metadata: event.metadata, embeddingModel: embedder.model,
          };
          const written = await tx.insert(documents).values(values).onConflictDoUpdate({
            target: documents.key,
            set: { ...values, updatedAt: new Date() },
            setWhere: sql`row(documents.title, documents.url, documents.author_email, documents.author_name,
                documents.timestamp, documents.content_hash, documents.embedding_model, documents.metadata)
              is distinct from row(excluded.title, excluded.url, excluded.author_email, excluded.author_name,
                excluded.timestamp, excluded.content_hash, excluded.embedding_model, excluded.metadata)`,
          }).returning({ key: documents.key });
          changedDocument = written.length > 0;
          if (needsEmbedding) {
            const excerpts = chunkContent(event);
            const embeddings = await embedder.embed(excerpts, 'passage');
            await tx.delete(chunks).where(eq(chunks.documentKey, key));
            if (excerpts.length > 0) {
              await tx.insert(chunks).values(excerpts.map((excerpt, position) => {
                const embedding = embeddings[position];
                if (!embedding) throw new Error('Missing document embedding');
                return { documentKey: key, excerpt, position, embedding };
              }));
            }
          }
        }

        const owner = and(eq(documentPermissions.documentKey, key), eq(documentPermissions.ownerUserId, event.owner_user_id));
        const [prior] = await tx.select().from(documentPermissions).where(owner);
        const observedAt = new Date(event.ingested_at);
        const permissions = {
          visibility: event.permissions.visibility,
          domain: event.author.email?.split('@')[1]?.trim().toLowerCase() || null,
          readUsers: uniqueSorted(event.permissions.read_users),
          readEmails: uniqueSorted(event.permissions.read_emails.map((email) => email.trim().toLowerCase())),
        };
        let changedPermissions = false;
        if (!prior || observedAt >= prior.observedAt) {
          changedPermissions = !prior || prior.visibility !== permissions.visibility || prior.domain !== permissions.domain
            || JSON.stringify(prior.readEmails) !== JSON.stringify(permissions.readEmails)
            || JSON.stringify(prior.readUsers) !== JSON.stringify(permissions.readUsers);
          if (changedPermissions || (prior && observedAt > prior.observedAt)) {
            const snapshot = { ...permissions, observedAt };
            await tx.insert(documentPermissions).values({
              ...snapshot, documentKey: key, ownerUserId: event.owner_user_id,
            }).onConflictDoUpdate({
              target: [documentPermissions.documentKey, documentPermissions.ownerUserId],
              set: snapshot,
            });
          }
        }
        if (changedDocument || changedPermissions) {
          counts.accepted++;
          changedKeys.add(key);
        } else counts.unchanged++;
      }

      for (const item of batch.deleted) {
        const key = documentKey(item);
        const removed = await tx.delete(documentPermissions).where(and(
          eq(documentPermissions.documentKey, key), eq(documentPermissions.ownerUserId, item.owner_user_id),
        )).returning({ key: documentPermissions.documentKey });
        if (removed.length === 0) continue;

        await tx.delete(documents).where(and(eq(documents.key, key), sql`not exists (
          select 1 from document_permissions where document_key = ${key}
        )`));
        counts.deleted++;
        changedKeys.add(key);
      }

      return counts;
    });

    if (changedKeys.size > 0) await onDocumentsChanged?.([...changedKeys]);
    return result;
  };
}
