import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export function createDb(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 3_000,
    query_timeout: 30_000,
    statement_timeout: 30_000,
  });
  pool.on('error', () => console.error('Idle PostgreSQL connection failed'));
  return { pool, db: drizzle(pool) };
}

export function createReadWriteDb(writeUrl: string, readUrl?: string) {
  const write = createDb(writeUrl);
  const read = readUrl && readUrl !== writeUrl ? createDb(readUrl) : null;
  return {
    pool: write.pool,
    db: write.db,
    readPool: read?.pool ?? null,
    readDb: read?.db ?? write.db,
    async close() {
      await Promise.all([write.pool.end(), read?.pool.end()]);
    },
  };
}

export type Db = ReturnType<typeof createDb>['db'];
