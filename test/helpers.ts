import { randomUUID } from 'node:crypto';
import type { CanonicalEvent } from '../src/ingest/contract.js';

export const TOKEN = 'x'.repeat(40);

export function event(overrides: Partial<CanonicalEvent> & { metadata?: Record<string, unknown> } = {}): CanonicalEvent {
  const now = new Date().toISOString();
  return {
    event_id: randomUUID(),
    timestamp: now,
    ingested_at: now,
    connector: 'google',
    source_tool: 'google_drive',
    source_id: 'doc-1',
    source_url: 'https://docs.google.com/document/d/doc-1',
    owner_user_id: 'u-alice',
    author: { id: null, name: 'Alice', email: 'alice@helios.fr', role: null, service: null },
    title: 'Procédure télétravail',
    content: 'Les salariés peuvent télétravailler deux jours par semaine.',
    content_type: 'doc',
    permissions: { visibility: 'private', read_users: ['u-alice'], read_emails: ['alice@helios.fr'], read_roles: [], read_services: [] },
    metadata: {},
    ...overrides,
  };
}

export function article(law: string, num: string, title: string, content: string, extra: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return event({
    connector: 'legal',
    source_tool: 'eurlex',
    source_id: `${law}:${num}`,
    source_url: `https://eur-lex.europa.eu/#art_${num}`,
    owner_user_id: 'system:legal',
    author: { id: null, name: 'Union européenne', email: null, role: null, service: null },
    title,
    content,
    content_type: 'regulation',
    permissions: { visibility: 'public', read_users: [], read_emails: [], read_roles: [], read_services: [] },
    metadata: { law, article: num },
    ...extra,
  });
}

export const alice = { id: 'u-alice', email: 'alice@helios.fr', domain: 'helios.fr' };
export const bob = { id: 'u-bob', email: 'bob@helios.fr', domain: 'helios.fr' };
export const eve = { id: 'u-eve', email: 'eve@other.com', domain: 'other.com' };
