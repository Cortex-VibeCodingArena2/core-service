import type { CanonicalEvent } from '../ingest/contract.js';

// The E5 model tokenizes subwords. This character budget leaves room for the title and prefix.
const CHAR_BUDGET = 1_500;
const OVERLAP = 225;

export function chunkContent(event: CanonicalEvent): string[] {
  const title = event.title?.trim().slice(0, 180);
  const content = event.content.replace(/\r\n?/g, '\n').trim();
  if (!content) return title ? [title] : [];
  const prefix = title ? `${title}\n` : '';
  if (!['doc', 'message', 'regulation'].includes(event.content_type) || content.length <= CHAR_BUDGET) {
    return [prefix + content];
  }

  const chunks: string[] = [];
  let start = 0;
  while (start < content.length) {
    const limit = Math.min(start + CHAR_BUDGET, content.length);
    const paragraph = content.lastIndexOf('\n', limit - 1);
    const word = content.lastIndexOf(' ', limit - 1);
    const preferred = paragraph > start + CHAR_BUDGET / 2 ? paragraph : word;
    const end = limit < content.length && preferred > start + CHAR_BUDGET / 2 ? preferred : limit;
    chunks.push(prefix + content.slice(start, end).trim());
    if (end === content.length) break;
    start = end - OVERLAP;
  }
  return chunks;
}
