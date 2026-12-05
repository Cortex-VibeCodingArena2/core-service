import { sql } from 'drizzle-orm';
import { customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, vector } from 'drizzle-orm/pg-core';

export const EMBEDDING_DIM = 384;
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export const documents = pgTable('documents', {
  key: text('document_key').primaryKey(),
  connector: text('connector').notNull(),
  sourceTool: text('source_tool').notNull(),
  sourceId: text('source_id').notNull(),
  title: text('title'),
  url: text('url'),
  contentType: text('content_type').notNull(),
  authorEmail: text('author_email'),
  authorName: text('author_name'),
  timestamp: timestamp('timestamp', { withTimezone: true }).notNull(),
  contentHash: text('content_hash').notNull(),
  embeddingModel: text('embedding_model').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const documentPermissions = pgTable('document_permissions', {
  documentKey: text('document_key').notNull().references(() => documents.key, { onDelete: 'cascade' }),
  ownerUserId: text('owner_user_id').notNull(),
  visibility: text('visibility', { enum: ['private', 'restricted', 'domain', 'public'] }).notNull(),
  domain: text('domain'),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
  readEmails: text('read_emails').array().notNull(),
  readUsers: text('read_users').array().notNull(),
}, (table) => [primaryKey({ columns: [table.documentKey, table.ownerUserId] })]);

export const chunks = pgTable('chunks', {
  documentKey: text('document_key').notNull().references(() => documents.key, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  excerpt: text('excerpt').notNull(),
  embedding: vector('embedding', { dimensions: EMBEDDING_DIM }).notNull(),
  tsv: tsvector('tsv').generatedAlwaysAs(sql`to_tsvector('french', "excerpt")`),
}, (table) => [
  primaryKey({ columns: [table.documentKey, table.position] }),
  index('chunks_embedding_hnsw').using('hnsw', table.embedding.op('vector_cosine_ops')),
  index('chunks_tsv_gin').using('gin', table.tsv),
]);
