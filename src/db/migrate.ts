import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { z } from 'zod';
import { createDb } from './index.js';

export async function runMigrations(databaseUrl: string) {
  const { pool, db } = createDb(databaseUrl);
  try {
    await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runMigrations(z.url({ protocol: /^postgres(ql)?$/ }).parse(process.env.DATABASE_URL));
  console.info('PostgreSQL migrations applied');
}
