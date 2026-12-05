import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectDocumentFormat,
  extractDocumentText,
  MAX_DOCUMENT_BYTES,
  UnsupportedDocumentError,
} from '../src/governance/documents.js';

test('détecte le format par extension sans tenir compte de la casse', () => {
  assert.equal(detectDocumentFormat('rapport.TXT', 'application/pdf'), 'text');
  assert.equal(detectDocumentFormat('rapport.md'), 'markdown');
  assert.equal(detectDocumentFormat('rapport.Markdown'), 'markdown');
  assert.equal(detectDocumentFormat('rapport.PDF'), 'pdf');
  assert.equal(detectDocumentFormat('rapport.Docx'), 'docx');
});

test('utilise le type MIME en l’absence d’extension reconnue', () => {
  assert.equal(detectDocumentFormat('rapport', 'text/plain; charset=utf-8'), 'text');
  assert.equal(detectDocumentFormat('rapport.bin', 'text/markdown'), 'markdown');
  assert.equal(detectDocumentFormat('rapport', 'application/pdf'), 'pdf');
  assert.equal(detectDocumentFormat('rapport', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'docx');
  assert.equal(detectDocumentFormat('rapport.bin'), null);
  assert.equal(detectDocumentFormat('rapport.bin', 'application/octet-stream'), null);
});

test('décode le texte UTF-8 avec BOM et normalise les sauts de ligne', async () => {
  const bytes = new TextEncoder().encode('\uFEFF  Procédure\r\n\r\n\r\nÉtape suivante\r\n');
  assert.deepEqual(await extractDocumentText({ filename: 'rapport.txt', bytes }), {
    text: 'Procédure\n\nÉtape suivante',
    format: 'text',
  });
});

test('rejette un document vide ou composé uniquement d’espaces', async () => {
  for (const text of ['', ' \r\n\t']) {
    await assert.rejects(
      extractDocumentText({ filename: 'rapport.txt', bytes: new TextEncoder().encode(text) }),
      UnsupportedDocumentError,
    );
  }
});

test('rejette un format inconnu', async () => {
  await assert.rejects(
    extractDocumentText({ filename: 'rapport.bin', bytes: new TextEncoder().encode('Texte') }),
    UnsupportedDocumentError,
  );
});

test('rejette un document dépassant la taille maximale', async () => {
  const bytes = new Uint8Array(MAX_DOCUMENT_BYTES + 1).fill(65);
  await assert.rejects(
    extractDocumentText({ filename: 'rapport.txt', bytes }),
    UnsupportedDocumentError,
  );
});
