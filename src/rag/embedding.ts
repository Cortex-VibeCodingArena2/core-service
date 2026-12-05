import { createHash } from 'node:crypto';
import { EMBEDDING_DIM } from '../db/schema.js';

const stopWords = new Set(
  'a au aux avec c ce ces comment d dans de des du en est et il l la le les leur n ne on ou par pas pour qu que quel quelle quels quelles qui s se sur un une y'.split(' '),
);

// Synonymes du corpus fictif. Le hachage fournit un vecteur reproductible hors ligne.
const synonyms = new Map([
  ['annonce', 'notifier'], ['avertir', 'notifier'], ['notification', 'notifier'], ['notifie', 'notifier'],
  ['fuite', 'incident'], ['violation', 'incident'],
  ['effacement', 'suppression'], ['effacer', 'suppression'], ['supprimer', 'suppression'],
  ['archiver', 'conservation'], ['archivage', 'conservation'], ['conserver', 'conservation'],
]);

export function demoEmbedding(text: string): number[] {
  const normalized = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const tokens = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  const features = new Set(tokens.filter((token) => !stopWords.has(token))
    .map((token) => synonyms.get(token) ?? token));
  const values = Array<number>(EMBEDDING_DIM).fill(0);
  for (const feature of features) {
    const hash = createHash('sha256').update(feature).digest();
    const bucket = hash.readUInt16BE(0) % values.length;
    const sign = hash.readUInt8(2) % 2 === 0 ? 1 : -1;
    values[bucket] = (values[bucket] ?? 0) + sign;
  }
  return values;
}
