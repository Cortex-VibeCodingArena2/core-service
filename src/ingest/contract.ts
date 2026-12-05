import { z } from 'zod';

const visibility = z.enum(['private', 'restricted', 'domain', 'public']);

const source = z.object({
  connector: z.string().regex(/^[^:]+$/),
  source_tool: z.string().regex(/^[^:]+$/),
  source_id: z.string().min(1),
  owner_user_id: z.string().min(1),
});

// Synced with integration-service/src/canonical.ts and docs/CORE_INGEST.md.
export const canonicalEvent = source.extend({
  event_id: z.uuid(),
  timestamp: z.iso.datetime(),
  ingested_at: z.iso.datetime(),
  source_url: z.url().nullable(),
  author: z.object({
    id: z.string().nullable(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    role: z.string().nullable(),
    service: z.string().nullable(),
  }),
  title: z.string().nullable(),
  content: z.string(),
  content_type: z.enum(['message', 'doc', 'file', 'event', 'ticket', 'regulation']),
  permissions: z.object({
    visibility,
    read_users: z.array(z.string()),
    read_emails: z.array(z.string()),
    read_roles: z.array(z.string()),
    read_services: z.array(z.string()),
  }),
  metadata: z.record(z.string(), z.unknown()),
});

export const ingestBatch = z.object({
  events: z.array(canonicalEvent).max(200),
  deleted: z.array(source),
});

export type CanonicalEvent = z.infer<typeof canonicalEvent>;
export type IngestBatch = z.infer<typeof ingestBatch>;

export function documentKey(item: z.infer<typeof source>): string {
  return `${item.connector}:${item.source_tool}:${item.source_id}`;
}
