import path from 'node:path';
import pg from 'pg';
try { process.loadEnvFile(path.join(import.meta.dirname, '..', '.env')); } catch {}

const connectionString =
  process.env.DATABASE_URL ?? 'postgres://postgres:secret@localhost:5434/findwork';

export const pool = new pg.Pool({ connectionString });
export const query = (text, params) => pool.query(text, params);
