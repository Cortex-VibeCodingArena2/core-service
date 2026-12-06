import type { ContentType, Visibility } from '../ingest/contract.js';

export type Corpus = 'internal' | 'legal';

export type Grant = {
  visibility: Visibility;
  read_emails: string[];
  read_users: string[];
  read_roles: string[];
  observedAt?: string;
};

/** Document tel qu'il est stocké : une ligne par documentKey, toutes sources confondues. */
export type StoredDocument = {
  documentKey: string;
  connector: string;
  sourceTool: string;
  sourceId: string;
  title: string | null;
  url: string | null;
  contentType: ContentType;
  authorName: string | null;
  authorEmail: string | null;
  timestamp: string;
  contentHash: string;
  embeddingModel: string;
  /** Droits par utilisateur propriétaire (un même Doc Google arrive une fois par utilisateur). */
  grants: Record<string, Grant>;
  metadata: Record<string, unknown>;
};

export type ChunkInput = { position: number; text: string; embedding: number[] };

export type SearchUser = { id: string; email: string; domain: string; role?: string };

export type SearchFilters = { corpus?: Corpus; connector?: string; contentType?: string[]; law?: string };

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

export type SearchQuery = {
  text: string;
  embedding: number[];
  embeddingModel: string;
  minSimilarity: number;
  user: SearchUser;
  k: number;
  filters?: SearchFilters;
};

export type CorpusStats = { documents: number; chunks: number };
export type KnowledgeStats = CorpusStats & { corpora: Record<string, CorpusStats> };

export interface KnowledgeStore {
  getDocument(documentKey: string): Promise<StoredDocument | null>;
  /** Remplace le document ; `chunks` à null = contenu inchangé, on garde les chunks existants. */
  saveDocument(doc: StoredDocument, chunks: ChunkInput[] | null): Promise<void>;
  deleteDocument(documentKey: string): Promise<boolean>;
  withDocumentLock?<T>(documentKey: string, fn: () => Promise<T>): Promise<T>;
  search(query: SearchQuery): Promise<Passage[]>;
  listDocuments?(filters?: { corpus?: Corpus }): Promise<StoredDocument[]>;
  stats(): Promise<KnowledgeStats>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

// Keep the persisted grant order independent of the host locale.
export const compareGrantValues = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** Union des droits de tous les propriétaires : c'est ce que le filtre de recherche lit. */
export function effectiveAccess(grants: Record<string, Grant>) {
  const all = Object.values(grants);
  const rank: Record<Visibility, number> = { private: 0, restricted: 1, domain: 2, public: 3 };
  const visibility = all.reduce<Visibility>((best, g) => (rank[g.visibility] > rank[best] ? g.visibility : best), 'private');
  const lower = (xs: string[] | undefined) => (xs ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean);
  return {
    visibility,
    readEmails: [...new Set(all.flatMap((g) => lower(g.read_emails)))].sort(compareGrantValues),
    readUsers: [...new Set(all.flatMap((g) => (g.read_users ?? []).filter(Boolean)))].sort(compareGrantValues),
    readRoles: [...new Set(all.flatMap((g) => lower(g.read_roles)))].sort(compareGrantValues),
  };
}

/** Même règle que le WHERE SQL : utilisée par le store mémoire et les tests. */
export function canRead(doc: StoredDocument, user: SearchUser) {
  if (doc.contentType === 'regulation') return true;
  const access = effectiveAccess(doc.grants);
  const email = user.email.trim().toLowerCase();
  const domain = user.domain.trim().toLowerCase();
  const role = (user.role ?? '').trim().toLowerCase();
  return access.visibility === 'public'
    || (access.visibility === 'domain' && !!domain && (doc.authorEmail ?? '').toLowerCase().split('@')[1] === domain)
    || (!!email && access.readEmails.includes(email))
    || (!!user.id && access.readUsers.includes(user.id))
    || (!!role && access.readRoles.includes(role));
}
