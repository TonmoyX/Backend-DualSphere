import pg from 'pg';
import { env } from './env.js';
import { logger } from '../lib/logger.js';

// Return BIGINT/COUNT as JS numbers (safe for our counter ranges)
pg.types.setTypeParser(20, (v) => Number(v));
// DATE stays a 'YYYY-MM-DD' string (avoids timezone shifts)
pg.types.setTypeParser(1082, (v) => v);

/**
 * Pool limits. Without them one network hiccup to the hosted database (Supabase pooler) left connections hanging on
 * dead sockets forever; once all of them hung, every request queued for good — "Database: Down", endless login
 * spinners, feeds that never loaded — until the service was restarted. Now:
 * - keepAlive notices dead connections,
 * - a query that takes too long fails (and its connection is thrown away, see `pool.query` / `tx`),
 * - waiting for a free connection is capped too, so requests fail fast instead of hanging.
 */
const QUERY_TIMEOUT_MS = 20_000;
export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  ssl: env.DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
  max: env.DATABASE_POOL_MAX,
  idleTimeoutMillis: 20_000,
  connectionTimeoutMillis: 10_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  query_timeout: QUERY_TIMEOUT_MS,
});

pool.on('error', (err) => logger.error({ err }, 'Postgres pool error'));

export type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  return pool.query<T>(text, params);
}

export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  const r = await pool.query<T>(text, params);
  return r.rows[0] as T | undefined;
}

/** Run fn inside a transaction; rolls back on throw. */
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let result: T;
  try {
    await client.query('BEGIN');
    result = await fn(client);
    await client.query('COMMIT');
  } catch (err) {
    // A failed ROLLBACK means the connection itself is broken (dead socket, timed out) → don't hand it back to the
    // pool, where the next request would hang on it
    const broken = await client.query('ROLLBACK').then(() => false, () => true);
    client.release(broken ? (err as Error) : undefined);
    throw err;
  }
  client.release();
  return result;
}
