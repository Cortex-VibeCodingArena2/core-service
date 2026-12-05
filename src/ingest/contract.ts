import { z } from 'zod';

/**
 * Copie du CanonicalEvent de integration-service/src/canonical.ts, avec deux écarts :
 * - `content_type` accepte `'regulation'` (textes juridiques, un événement par article) ;
 * - aucune limite de taille sur `content` : le core fait son propre découpage.
 * À réaligner sur canonical.ts quand la PR de Nicolas sera mergée.
 */
export const visibility = z.enum(['private', 'restricted', 'domain', 'public']);
export const contentType = z.enum(['message', 'doc', 'file', 'event', 'ticket', 'regulation']);

export const canonicalEvent = z.object({
  event_id: z.uuid(),
  timestamp: z.iso.datetime({ offset: true }),
  ingested_at: z.iso.datetime({ offset: true }),
  connector: z.string().regex(/^[^:]+$/).max(64),
  source_tool: z.string().regex(/^[^:]+$/).max(64),
  source_id: z.string().min(1).max(512),
  source_url: z.url().nullable(),
  owner_user_id: z.string().min(1),
  author: z.object({
    id: z.string().nullable(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    role: z.string().nullable(),
    service: z.string().nullable(),
  }),
  title: z.string().nullable(),
  content: z.string(),
  content_type: contentType,
  permissions: z.object({
    visibility,
    read_users: z.array(z.string()),
    read_emails: z.array(z.string()),
    read_roles: z.array(z.string()),
    read_services: z.array(z.string()),
  }),
  metadata: z.record(z.string(), z.unknown()),
});

export const deletedRef = z.object({
  connector: z.string().min(1),
  source_tool: z.string().min(1),
  source_id: z.string().min(1),
  owner_user_id: z.string().min(1),
});

export const MAX_EVENTS_PER_BATCH = 200;

export const ingestBatch = z.object({
  events: z.array(z.unknown()).max(MAX_EVENTS_PER_BATCH),
  deleted: z.array(deletedRef).max(MAX_EVENTS_PER_BATCH * 10).default([]),
});

export type CanonicalEvent = z.infer<typeof canonicalEvent>;
export type DeletedRef = z.infer<typeof deletedRef>;
export type ContentType = z.infer<typeof contentType>;
export type Visibility = z.infer<typeof visibility>;

export const documentKey = (e: { connector: string; source_tool: string; source_id: string }) =>
  `${e.connector}:${e.source_tool}:${e.source_id}`;
