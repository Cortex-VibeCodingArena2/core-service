import { extname } from 'node:path';

export type DocumentFormat = 'text' | 'markdown' | 'pdf' | 'docx';
export class UnsupportedDocumentError extends Error {}
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

export function detectDocumentFormat(filename: string, mimeType?: string): DocumentFormat | null {
  switch (extname(filename).toLowerCase()) {
    case '.txt': return 'text';
    case '.md':
    case '.markdown': return 'markdown';
    case '.pdf': return 'pdf';
    case '.docx': return 'docx';
  }

  switch (mimeType?.split(';', 1)[0]?.trim().toLowerCase()) {
    case 'text/plain': return 'text';
    case 'text/markdown': return 'markdown';
    case 'application/pdf': return 'pdf';
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': return 'docx';
    default: return null;
  }
}

export async function extractDocumentText(
  { filename, mimeType, bytes }: { filename: string; mimeType?: string; bytes: Uint8Array },
): Promise<{ text: string; format: DocumentFormat }> {
  const format = detectDocumentFormat(filename, mimeType);
  if (!format) throw new UnsupportedDocumentError('Format de document non pris en charge.');
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
    throw new UnsupportedDocumentError('Le document dépasse la taille maximale de 5 Mio.');
  }

  let rawText: string;
  if (format === 'pdf') {
    const { extractText } = await import('unpdf');
    const { text } = await extractText(bytes, { mergePages: true });
    rawText = text;
  } else if (format === 'docx') {
    const { default: mammoth } = await import('mammoth');
    const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    rawText = value;
  } else {
    // TextDecoder retire le BOM UTF-8 en début de fichier.
    rawText = new TextDecoder('utf-8').decode(bytes);
  }

  const text = rawText.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new UnsupportedDocumentError('Le document ne contient pas de texte.');
  return { text, format };
}
