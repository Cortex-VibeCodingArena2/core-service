import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { z } from 'zod';
import { createDb } from './index.js';

// Fixed advisory lock ID so concurrent pod startups serialize Drizzle migrations safely.
const MIGRATE_LOCK_ID = '87421094321094321';

export async function runMigrations(databaseUrl: string) {
  const { pool, db } = createDb(databaseUrl);
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATE_LOCK_ID]);
    try {
      await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
    } finally {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATE_LOCK_ID]).catch(() => {});
    }
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runMigrations(z.url({ protocol: /^postgres(ql)?$/ }).parse(process.env.DATABASE_URL));
  console.info('PostgreSQL migrations applied');
}
