import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import type { CoreEnv } from '../env.js';

export type RagDb = PgDatabase<PgQueryResultHKT>;
export const migrationsFolder = fileURLToPath(new URL('../../drizzle/', import.meta.url));

export function createDb(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 3_000,
    query_timeout: 10_000,
    statement_timeout: 10_000,
  });
  pool.on('error', () => console.error('Idle PostgreSQL connection failed'));
  return { pool, db: drizzle(pool) };
}

export async function openRagDb(env: Pick<CoreEnv, 'STORE' | 'DATABASE_URL'>) {
  if (env.STORE === 'memory') {
    const [{ PGlite }, { vector }, { drizzle: embeddedDrizzle }, { migrate }] = await Promise.all([
      import('@electric-sql/pglite'),
      import('@electric-sql/pglite-pgvector'),
      import('drizzle-orm/pglite'),
      import('drizzle-orm/pglite/migrator'),
    ]);
    const client = await PGlite.create({ extensions: { vector } });
    const db = embeddedDrizzle(client);
    try {
      await migrate(db, { migrationsFolder });
    } catch (error) {
      await client.close();
      throw error;
    }
    return { db, close: () => client.close() };
  }

  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required when STORE=postgres');
  const { pool, db } = createDb(env.DATABASE_URL);
  return { db, close: () => pool.end() };
}

export async function isRagDbReady(db: RagDb): Promise<boolean> {
  try {
    await db.execute(sql`select 1 from chunks limit 1`);
    return true;
  } catch {
    return false;
  }
}
