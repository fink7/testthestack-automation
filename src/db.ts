import { readFile } from 'node:fs/promises';
import pg from 'pg';

/** Opens the database and creates any missing tables. */
export async function openDb(url = process.env.DATABASE_URL): Promise<pg.Pool> {
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  const pool = new pg.Pool({ connectionString: url });
  await pool.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  return pool;
}
