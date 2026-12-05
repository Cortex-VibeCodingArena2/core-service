import type { PGlite } from '@electric-sql/pglite';
import documents from '../../fixtures/rag-documents.json' with { type: 'json' };
import { demoEmbedding } from '../rag/embedding.ts';

export async function seedDemoDocuments(db: PGlite): Promise<void> {
  await db.transaction(async (tx) => {
    for (const document of documents) {
      const documentKey = `fixture:rag-demo:${document.sourceId}`;
      const excerpt = `${document.title}\n${document.text}`;
      const embedding = demoEmbedding(excerpt);
      if (!embedding) throw new Error(`Document de démo vide (${documentKey}).`);

      await tx.query(`
        INSERT INTO documents (
          document_key, connector, title, url, content_type, author_email,
          published_at, visibility, read_emails, read_users, metadata
        ) VALUES ($1, 'fixture', $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (document_key) DO UPDATE SET
          title = EXCLUDED.title,
          url = EXCLUDED.url,
          content_type = EXCLUDED.content_type,
          author_email = EXCLUDED.author_email,
          published_at = EXCLUDED.published_at,
          visibility = EXCLUDED.visibility,
          read_emails = EXCLUDED.read_emails,
          read_users = EXCLUDED.read_users,
          metadata = EXCLUDED.metadata
      `, [
        documentKey, document.title, document.url, document.contentType, document.authorEmail,
        document.publishedAt, document.visibility, document.readEmails, document.readUsers,
        JSON.stringify(document.metadata),
      ]);

      await tx.query(`
        INSERT INTO chunks (document_key, position, excerpt, embedding)
        VALUES ($1, 0, $2, $3::vector)
        ON CONFLICT (document_key, position) DO UPDATE SET
          excerpt = EXCLUDED.excerpt,
          embedding = EXCLUDED.embedding
      `, [documentKey, excerpt, embedding]);
    }
  });
}
