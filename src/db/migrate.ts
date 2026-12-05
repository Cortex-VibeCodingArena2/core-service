import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { z } from 'zod';
import { createDb, migrationsFolder } from './index.js';

const connectionString = z.url({ protocol: /^postgres(ql)?$/ }).parse(process.env.DATABASE_URL);
const { pool, db } = createDb(connectionString);
try {
  await migrate(db, { migrationsFolder });
  console.info('PostgreSQL migrations applied');
} finally {
  await pool.end();
}
