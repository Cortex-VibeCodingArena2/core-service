import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';

export async function openRagDatabase(directory = 'memory://'): Promise<PGlite> {
  const schema = await readFile(new URL('./rag.sql', import.meta.url), 'utf8');
  const db = await PGlite.create(directory, { extensions: { vector } });
  try {
    await db.exec(schema);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
