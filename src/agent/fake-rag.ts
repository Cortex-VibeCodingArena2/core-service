import { normalizeQuestion } from '../cache/answers.js';
import { FAKE_PASSAGES, type FakeDoc } from './fake-rag-data.js';
import type { Passage, SearchInput, UserIdentity } from './types.js';

function canRead(doc: FakeDoc, user: UserIdentity): boolean {
  if (doc.contentType === 'regulation' || doc.visibility === 'public') return true;
  const authorDomain = doc.author?.split('@')[1]?.toLowerCase();
  const role = (user.role ?? '').trim().toLowerCase();
  if (doc.visibility === 'domain' && authorDomain === user.domain.toLowerCase()) return true;
  if (user.email && doc.readEmails.map((e) => e.toLowerCase()).includes(user.email.toLowerCase())) return true;
  if (user.id && doc.readUsers.includes(user.id)) return true;
  if (role && doc.readRoles.map((r) => r.toLowerCase()).includes(role)) return true;
  return false;
}

const stem = (word: string) => (word.length > 5 ? word.slice(0, 5) : word);

function score(doc: FakeDoc, terms: string[]): number {
  const title = new Set(normalizeQuestion(doc.title ?? '').split(' ').map(stem));
  const body = normalizeQuestion(`${doc.excerpt} ${JSON.stringify(doc.metadata)}`).split(' ').map(stem);
  const bodyCounts = new Map<string, number>();
  for (const word of body) bodyCounts.set(word, (bodyCounts.get(word) ?? 0) + 1);
  let total = 0;
  for (const term of terms) {
    if (title.has(term)) total += 3;
    total += Math.min(bodyCounts.get(term) ?? 0, 3);
  }
  return total;
}

export async function fakeSearchKnowledge(input: SearchInput): Promise<Passage[]> {
  const terms = [...new Set(normalizeQuestion(input.query).split(' ').filter((t) => t.length > 1).map(stem))];
  const { corpus, contentType, law, connector } = input.filters ?? {};
  return FAKE_PASSAGES
    .filter((doc) => corpus !== 'legal' || doc.contentType === 'regulation')
    .filter((doc) => corpus !== 'internal' || doc.contentType !== 'regulation')
    .filter((doc) => canRead(doc, input.user))
    .filter((doc) => !contentType?.length || contentType.includes(doc.contentType))
    .filter((doc) => !law || String(doc.metadata['law'] ?? '').toLowerCase() === law.toLowerCase())
    .filter((doc) => !connector || doc.documentKey.startsWith(`${connector}:`))
    .map((doc) => ({ doc, score: score(doc, terms) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, input.k ?? 8)
    .map(({ doc, score: value }): Passage => {
      const { visibility: _visibility, readEmails: _readEmails, readRoles: _readRoles, readUsers: _readUsers, ...passage } = doc;
      return { ...passage, score: value };
    });
}
