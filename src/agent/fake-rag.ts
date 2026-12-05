import { normalizeQuestion } from '../cache/answers.js';
import { FAKE_PASSAGES } from './fake-rag-data.js';
import type { Passage, SearchInput, UserIdentity } from './types.js';

// FACTICE : remplace `searchKnowledge()` (src/rag/search.ts) tant que le RAG n'est pas prêt.
// Même signature, même filtre de droits que la requête SQL du README, classement par mots-clés.

type FakeDoc = (typeof FAKE_PASSAGES)[number];

function canRead(doc: FakeDoc, user: UserIdentity): boolean {
  if (doc.visibility === 'public') return true;
  const authorDomain = doc.author?.split('@')[1]?.toLowerCase();
  if (doc.visibility === 'domain' && authorDomain === user.domain.toLowerCase()) return true;
  return doc.readEmails.map((e) => e.toLowerCase()).includes(user.email.toLowerCase());
}

// Racine grossière : les 5 premières lettres suffisent pour rapprocher « conserve » et « conservation ».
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
  const { contentType, law, connector } = input.filters ?? {};
  return FAKE_PASSAGES
    .filter((doc) => canRead(doc, input.user))
    .filter((doc) => !contentType?.length || contentType.includes(doc.contentType))
    .filter((doc) => !law || String(doc.metadata['law'] ?? '').toLowerCase() === law.toLowerCase())
    .filter((doc) => !connector || doc.documentKey.startsWith(`${connector}:`))
    .map((doc) => ({ doc, score: score(doc, terms) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, input.k ?? 8)
    .map(({ doc, score: value }): Passage => {
      const { visibility: _visibility, readEmails: _readEmails, ...passage } = doc;
      return { ...passage, score: value };
    });
}
