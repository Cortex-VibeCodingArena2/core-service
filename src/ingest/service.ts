import { createHash } from 'node:crypto';
import { CHUNKER_VERSION, chunkEvent } from '../rag/chunk.js';
import type { Embedder } from '../rag/embed.js';
import { compareGrantValues, type Grant, type KnowledgeStore, type StoredDocument } from '../rag/types.js';
import { type CanonicalEvent, canonicalEvent, type DeletedRef, documentKey } from './contract.js';

export type IngestResult = {
  accepted: number;
  unchanged: number;
  deleted: number;
  changedKeys: string[];
};

export class InvalidBatch extends Error {
  constructor(readonly invalid: { index: number; issues: string[] }[]) {
    super('invalid_batch');
  }
}

/**
 * Hash de tout ce qui change les chunks ou leurs vecteurs : contenu, titre, type, loi/article,
 * version du découpage et modèle d'embeddings. Même hash = pas de revectorisation.
 */
export function contentHash(e: CanonicalEvent, embeddingModel: string) {
  const law = e.metadata.law ?? null;
  const article = e.metadata.article ?? null;
  return createHash('sha256')
    .update(JSON.stringify([CHUNKER_VERSION, embeddingModel, e.content_type, e.title, e.content, law, article]))
    .digest('hex');
}

const grantOf = (e: CanonicalEvent): Grant => ({
  visibility: e.permissions.visibility,
  read_emails: [...new Set(e.permissions.read_emails.map((x) => x.trim().toLowerCase()).filter(Boolean))].sort(compareGrantValues),
  read_users: [...new Set(e.permissions.read_users.filter(Boolean))].sort(compareGrantValues),
  read_roles: [...new Set(e.permissions.read_roles.map((x) => x.trim().toLowerCase()).filter(Boolean))].sort(compareGrantValues),
  observedAt: e.ingested_at,
});

function grantsEqual(a: Record<string, Grant>, b: Record<string, Grant>): boolean {
  const entries = Object.entries(a);
  if (entries.length !== Object.keys(b).length) return false;
  return entries.every(([k, ga]) => {
    if (!Object.hasOwn(b, k)) return false;
    const gb = b[k]!;
    const ra = ga.read_roles ?? [];
    const rb = gb.read_roles ?? [];
    return ga.visibility === gb.visibility
      && ga.read_emails.length === gb.read_emails.length
      && ga.read_users.length === gb.read_users.length
      && ra.length === rb.length
      && ga.read_emails.every((v, i) => v === gb.read_emails[i])
      && ga.read_users.every((v, i) => v === gb.read_users[i])
      && ra.every((v, i) => v === rb[i]);
  });
}

/** Valide tout le lot avant d'écrire quoi que ce soit : un lot invalide est refusé en entier (400). */
export function parseEvents(raw: unknown[]) {
  const events: CanonicalEvent[] = [];
  const invalid: { index: number; issues: string[] }[] = [];
  raw.forEach((item, index) => {
    const parsed = canonicalEvent.safeParse(item);
    if (parsed.success) events.push(parsed.data);
    else invalid.push({ index, issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) });
  });
  if (invalid.length) throw new InvalidBatch(invalid);
  return events;
}

export function createIngestor(store: KnowledgeStore, embedder: Embedder) {
  const locks = new Map<string, Promise<void>>();

  async function withDocumentLock(key: string, fn: () => Promise<void>) {
    const prev = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = prev.then(() => gate);
    locks.set(key, tail);
    await prev;
    try {
      if (store.withDocumentLock) await store.withDocumentLock(key, fn);
      else await fn();
    } finally {
      release();
      if (locks.get(key) === tail) locks.delete(key);
    }
  }

  return async function ingest(events: CanonicalEvent[], deleted: DeletedRef[]): Promise<IngestResult> {
    const changed = new Set<string>();
    let accepted = 0;
    let unchanged = 0;
    let removed = 0;

    // Dans un même lot, le dernier événement d'une clé et d'un propriétaire l'emporte.
    const latest = new Map<string, CanonicalEvent>();
    for (const e of events) latest.set(`${documentKey(e)}\u0000${e.owner_user_id}`, e);

    for (const e of latest.values()) {
      const key = documentKey(e);
      await withDocumentLock(key, async () => {
        const hash = contentHash(e, embedder.model);
        const existing = await store.getDocument(key);
        const priorGrant = existing?.grants[e.owner_user_id];
        const staleGrant = priorGrant?.observedAt !== undefined
          && new Date(e.ingested_at).getTime() < new Date(priorGrant.observedAt).getTime();
        const nextGrant = staleGrant ? priorGrant : grantOf(e);
        const grants = { ...(existing?.grants ?? {}), [e.owner_user_id]: nextGrant };
        const staleContent = existing !== null && new Date(e.timestamp).getTime() < new Date(existing.timestamp).getTime();
        if (staleContent) {
          await store.saveDocument({ ...existing, grants }, null);
          unchanged++;
          if (!grantsEqual(existing.grants, grants)) changed.add(key);
          return;
        }
        const doc: StoredDocument = {
          documentKey: key,
          connector: e.connector,
          sourceTool: e.source_tool,
          sourceId: e.source_id,
          title: e.title,
          url: e.source_url,
          contentType: e.content_type,
          authorName: e.author.name,
          authorEmail: e.author.email?.toLowerCase() ?? null,
          timestamp: e.timestamp,
          contentHash: hash,
          embeddingModel: embedder.model,
          grants,
          metadata: e.metadata,
        };
        if (existing && existing.contentHash === hash) {
          // Même contenu : droits et métadonnées seulement, sans revectoriser.
          await store.saveDocument(doc, null);
          unchanged++;
          if (!grantsEqual(existing.grants, grants)) changed.add(key);
          return;
        }
        const texts = chunkEvent(e).filter((t) => t.trim());
        const vectors = texts.length ? await embedder.embedPassages(texts) : [];
        await store.saveDocument(doc, texts.map((text, position) => ({ position, text, embedding: vectors[position]! })));
        accepted++;
        changed.add(key);
      });
    }

    for (const ref of deleted) {
      const key = documentKey(ref);
      await withDocumentLock(key, async () => {
        const existing = await store.getDocument(key);
        if (!existing) return;
        const { [ref.owner_user_id]: _gone, ...rest } = existing.grants;
        if (Object.keys(rest).length && Object.keys(rest).length < Object.keys(existing.grants).length) {
          // D'autres utilisateurs voient encore ce document : on retire seulement ce propriétaire.
          await store.saveDocument({ ...existing, grants: rest }, null);
        } else if (!Object.keys(rest).length) {
          await store.deleteDocument(key);
          removed++;
        } else return;
        changed.add(key);
      });
    }

    return { accepted, unchanged, deleted: removed, changedKeys: [...changed] };
  };
}

export type Ingestor = ReturnType<typeof createIngestor>;
