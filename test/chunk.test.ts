import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunkEvent, splitParagraphs } from '../src/rag/chunk.js';
import { article, event } from './helpers.js';

test('regulation: one chunk per article, never truncated, prefixed with the citation', () => {
  const body = 'Paragraphe. '.repeat(150); // ~1 800 caractères : sous le seuil de redécoupage
  const chunks = chunkEvent(article('RGPD', '33', "Notification à l'autorité de contrôle", body));
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0]!.startsWith("RGPD, article 33 - Notification à l'autorité de contrôle\n"));
  assert.ok(chunks[0]!.includes(body.trim()));
});

test('regulation: a very long article is split, each part keeps the citation', () => {
  const body = Array.from({ length: 40 }, (_, i) => `${i + 1}. ${'Texte du paragraphe. '.repeat(15)}`).join('\n\n');
  const chunks = chunkEvent(article('RGPD', '4', 'Définitions', body));
  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.ok(c.startsWith('RGPD, article 4 - Définitions\n'));
    assert.ok(c.length < 2_000, `chunk of ${c.length} chars exceeds the e5 window`);
  }
});

test('doc: split around 650 tokens with overlap, title prefix', () => {
  const para = 'Une phrase de procédure interne assez longue pour remplir. '.repeat(8);
  const content = Array.from({ length: 20 }, () => para).join('\n\n');
  const chunks = chunkEvent(event({ content }));
  assert.ok(chunks.length >= 3);
  for (const c of chunks) {
    assert.ok(c.startsWith('Procédure télétravail\n'));
    assert.ok(c.length <= 2_600 + 600 + 30);
  }
});

test('message: one chunk with the subject, event: title + metadata', () => {
  assert.deepEqual(chunkEvent(event({ content_type: 'message', title: 'Re: incident', content: 'Bonjour' })), ['Re: incident\nBonjour']);
  const [only] = chunkEvent(event({ content_type: 'event', title: 'Comité RGPD', content: '', metadata: { location: 'Salle 2' } }));
  assert.equal(only, 'Comité RGPD\nlocation: Salle 2');
});

test('hard splits keep sentence punctuation and the unpunctuated tail', () => {
  assert.deepEqual(splitParagraphs('! Un. Deux ! La fin', 8, 2), ['! Un.', 'Deux !', 'La fin']);
  assert.deepEqual(splitParagraphs('abcdefghijklmno', 5, 2), ['abcde', 'fghij', 'klmno']);
});

test('splitParagraphs never drops text', () => {
  const text = Array.from({ length: 30 }, (_, i) => `Paragraphe ${i}.`).join('\n\n');
  const joined = splitParagraphs(text, 100, 15).join('\n\n');
  for (let i = 0; i < 30; i++) assert.ok(joined.includes(`Paragraphe ${i}.`));
});
