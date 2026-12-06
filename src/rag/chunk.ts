import type { CanonicalEvent } from '../ingest/contract.js';

/** Approximation suffisante pour du français : ~4 caractères par token. */
const CHARS_PER_TOKEN = 4;
const DOC_TARGET = 650 * CHARS_PER_TOKEN;
const OVERLAP = Math.round(DOC_TARGET * 0.15);
/**
 * multilingual-e5-small ne lit que 512 tokens (~1 800 caractères en français) : au-delà, la fin
 * d'un article n'est pas vectorisée. Un article plus long est donc redécoupé par paragraphes,
 * chaque partie gardant la citation. Le plein texte, lui, couvre toujours tout le chunk.
 */
const REGULATION_MAX = 2_000;
const REGULATION_TARGET = 1_500;

/** À incrémenter à chaque changement de découpage : force la réindexation (hash différent). */
export const CHUNKER_VERSION = 3;

const normalize = (text: string) => text.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

/** Regroupe des paragraphes jusqu'à `target` caractères, avec chevauchement. */
export function splitParagraphs(text: string, target: number, overlap: number): string[] {
  const paragraphs = normalize(text).split(/\n\n+/).flatMap((p) => (p.length > target ? hardSplit(p, target) : [p]));
  const chunks: string[] = [];
  let current = '';
  for (const p of paragraphs) {
    if (current && current.length + p.length + 2 > target) {
      chunks.push(current);
      const tail = current.slice(-overlap);
      const cut = tail.search(/[.!?]\s|\n/);
      current = cut >= 0 ? tail.slice(cut + 1).trim() : '';
    }
    current = current ? `${current}\n\n${p}` : p;
  }
  if (current) chunks.push(current);
  return chunks;
}

function hardSplit(p: string, target: number): string[] {
  const sentences = p.match(/[^.!?]+(?:[.!?]+\s*)?|[.!?]+\s*/g) ?? [p];
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length > target) { out.push(cur.trim()); cur = ''; }
    if (s.length > target) {
      for (let i = 0; i < s.length; i += target) out.push(s.slice(i, i + target).trim());
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Libellé de citation : « RGPD, article 33 ». */
export function citation(event: Pick<CanonicalEvent, 'title' | 'metadata'>) {
  const law = typeof event.metadata.law === 'string' ? event.metadata.law : null;
  const article = event.metadata.article != null ? String(event.metadata.article) : null;
  if (law && article) return `${law}, article ${article}`;
  return event.title ?? law ?? '';
}

/**
 * Découpe un événement selon son content_type (voir README, « Découpage »).
 * Chaque chunk est préfixé d'un en-tête (titre, loi, article) : il est embarqué tel quel,
 * ce qui aide la recherche vectorielle et plein texte à retrouver « article 33 ».
 */
export function chunkEvent(event: CanonicalEvent): string[] {
  const content = normalize(event.content);
  const title = event.title?.trim() ?? '';
  switch (event.content_type) {
    case 'regulation': {
      const head = [citation(event), title].filter((x, i, a) => x && a.indexOf(x) === i).join(' - ');
      const parts = content.length > REGULATION_MAX ? splitParagraphs(content, REGULATION_TARGET, 200) : [content];
      return parts.map((p) => (head ? `${head}\n${p}` : p));
    }
    case 'doc':
      return splitParagraphs(content, DOC_TARGET, OVERLAP).map((p) => (title ? `${title}\n${p}` : p));
    case 'message': {
      const parts = content.length > DOC_TARGET * 1.5 ? splitParagraphs(content, DOC_TARGET, OVERLAP) : [content];
      return parts.map((p) => (title ? `${title}\n${p}` : p));
    }
    default: {
      const meta = Object.entries(event.metadata)
        .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
        .slice(0, 8)
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join('\n');
      const text = [title, content, meta].filter(Boolean).join('\n');
      return [text.slice(0, DOC_TARGET * 2)];
    }
  }
}
