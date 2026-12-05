import { sql } from 'drizzle-orm';
import { customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid, vector } from 'drizzle-orm/pg-core';
import type { ProcessRecord, ProcessRule, ProcessScope } from '../governance/types.js';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/** Dimension du modèle d'embeddings par défaut (multilingual-e5-small). La changer impose une migration et une réindexation. */
export const EMBEDDING_DIM = 384;

export const documents = pgTable('documents', {
  documentKey: text('document_key').primaryKey(),
  connector: text('connector').notNull(),
  sourceTool: text('source_tool').notNull(),
  sourceId: text('source_id').notNull(),
  title: text('title'),
  url: text('url'),
  contentType: text('content_type').notNull(),
  authorName: text('author_name'),
  authorEmail: text('author_email'),
  timestamp: timestamp('timestamp', { withTimezone: true, mode: 'string' }).notNull(),
  contentHash: text('content_hash').notNull(),
  embeddingModel: text('embedding_model').notNull().default('Xenova/multilingual-e5-small'),
  visibility: text('visibility').notNull(),
  readEmails: text('read_emails').array().notNull().default(sql`'{}'::text[]`),
  readUsers: text('read_users').array().notNull().default(sql`'{}'::text[]`),
  readRoles: text('read_roles').array().notNull().default(sql`'{}'::text[]`),
  grants: jsonb('grants').$type<Record<string, unknown>>().notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('documents_connector_idx').on(t.connector),
  index('documents_read_emails_idx').using('gin', t.readEmails),
  index('documents_read_users_idx').using('gin', t.readUsers),
  index('documents_read_roles_idx').using('gin', t.readRoles),
]);

export const chunks = pgTable('chunks', {
  id: uuid('id').primaryKey().defaultRandom(),
  documentKey: text('document_key').notNull().references(() => documents.documentKey, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  text: text('text').notNull(),
  embedding: vector('embedding', { dimensions: EMBEDDING_DIM }).notNull(),
  tsv: tsvector('tsv').notNull().generatedAlwaysAs(sql`to_tsvector('french', "text")`),
}, (t) => [
  index('chunks_document_idx').on(t.documentKey),
  index('chunks_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  index('chunks_tsv_idx').using('gin', t.tsv),
]);

export const processes = pgTable('processes', {
  id: text('id').primaryKey(),
  parentId: text('parent_id'),
  title: text('title').notNull(),
  department: text('department').notNull(),
  summary: text('summary').notNull(),
  trigger: text('trigger'),
  owner: text('owner').notNull(),
  status: text('status').notNull(),
  version: integer('version').notNull().default(0),
  sourceKind: text('source_kind').notNull(),
  sourceLabel: text('source_label').notNull(),
  sourceDocumentKey: text('source_document_key'),
  steps: jsonb('steps').$type<string[]>().notNull(),
  rules: jsonb('rules').$type<ProcessRule[]>().notNull(),
  appliesTo: jsonb('applies_to').$type<ProcessScope>().notNull()
    .default(sql`'{"description":"","keywords":[],"sources":[]}'::jsonb`),
  calls: text('calls').array().notNull().default(sql`'{}'::text[]`),
  targetRoles: text('target_roles').array().notNull().default(sql`'{}'::text[]`),
  validatedAt: text('validated_at'),
  validatedBy: text('validated_by'),
  rejectedAt: text('rejected_at'),
  rejectedBy: text('rejected_by'),
  rejectionReason: text('rejection_reason'),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t) => [
  index('processes_parent_id_idx').on(t.parentId),
]);

export const processVersions = pgTable('process_versions', {
  processId: text('process_id').notNull().references(() => processes.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  snapshot: jsonb('snapshot').$type<ProcessRecord>().notNull(),
  validatedAt: timestamp('validated_at', { withTimezone: true, mode: 'string' }).notNull(),
  validatedBy: text('validated_by').notNull(),
}, (t) => [
  primaryKey({ columns: [t.processId, t.version] }),
]);

export const alerts = pgTable('alerts', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  severity: text('severity').notNull(),
  status: text('status').notNull(),
  title: text('title').notNull(),
  shortContext: text('short_context').notNull(),
  sourceLabel: text('source_label').notNull(),
  sourceTool: text('source_tool').notNull(),
  relatedProcessId: text('related_process_id'),
  relatedProcessTitle: text('related_process_title'),
  relatedPerson: text('related_person'),
  legalReference: text('legal_reference'),
  rawExcerpt: text('raw_excerpt').notNull(),
  targetRoles: text('target_roles').array().notNull().default(sql`'{}'::text[]`),
  recipients: text('recipients').array().notNull().default(sql`'{}'::text[]`),
  readBy: text('read_by').array().notNull().default(sql`'{}'::text[]`),
  aiSummary: jsonb('ai_summary').$type<{
    summary: string;
    impact: string;
    recommendation: string;
    generatedAt: string;
    mode: 'live' | 'fallback';
  } | null>(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t) => [
  index('alerts_kind_idx').on(t.kind),
  index('alerts_status_idx').on(t.status),
  index('alerts_recipients_idx').using('gin', t.recipients),
]);

export const orgMembers = pgTable('org_members', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  role: text('role').notNull(),
  department: text('department').notNull(),
  managerId: text('manager_id'),
});
