import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { config } from '../config.js';
import { log } from '../core/logger.js';

/**
 * Thin database abstraction so the rest of the app is storage-agnostic.
 *
 *  - DATABASE_URL set  -> real Postgres via `pg` (Supabase / Render).
 *  - DATABASE_URL unset -> embedded PGlite (real Postgres in WASM) persisted
 *    to ./.data/pglite. Same SQL dialect, zero setup, great for local + tests.
 *
 * Both back-ends speak `$1` placeholders and return `{ rows }`, so callers
 * never branch on which one is active.
 */
export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
}

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Run a multi-statement SQL script (e.g. schema.sql). No parameters. */
  exec(sql: string): Promise<void>;
  /** Run fn inside a transaction. Rolls back on throw. */
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly kind: 'pg' | 'pglite';
}

// --- pg (Postgres server) --------------------------------------------------

class PgDb implements Db {
  readonly kind = 'pg' as const;
  constructor(private pool: pg.Pool) {}

  async query<T>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
    const r = await this.pool.query(text, params as unknown[]);
    return { rows: r.rows as T[] };
  }

  async exec(sql: string): Promise<void> {
    // Simple-query protocol (no params) permits multiple statements.
    await this.pool.query(sql);
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const txDb: Db = {
      kind: 'pg',
      query: async <U>(text: string, params?: unknown[]) => {
        const r = await client.query(text, params as unknown[]);
        return { rows: r.rows as U[] };
      },
      exec: async (sql: string) => {
        await client.query(sql);
      },
      transaction: () => {
        throw new Error('nested transactions are not supported');
      },
      close: async () => {},
    };
    try {
      await client.query('BEGIN');
      const out = await fn(txDb);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

// --- PGlite (embedded) -----------------------------------------------------

class PgliteDb implements Db {
  readonly kind = 'pglite' as const;
  constructor(private lite: PGlite) {}

  async query<T>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
    const r = await this.lite.query(text, params as unknown[]);
    return { rows: r.rows as T[] };
  }

  async exec(sql: string): Promise<void> {
    // PGlite's exec() handles multi-statement scripts.
    await this.lite.exec(sql);
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    // PGlite runs single-connection; emulate with BEGIN/COMMIT on itself.
    const txDb: Db = {
      kind: 'pglite',
      query: (text, params) => this.query(text, params),
      exec: (sql) => this.exec(sql),
      transaction: () => {
        throw new Error('nested transactions are not supported');
      },
      close: async () => {},
    };
    try {
      await this.lite.query('BEGIN');
      const out = await fn(txDb);
      await this.lite.query('COMMIT');
      return out;
    } catch (err) {
      await this.lite.query('ROLLBACK');
      throw err;
    }
  }

  async close(): Promise<void> {
    await this.lite.close();
  }
}

// --- singleton -------------------------------------------------------------

let instance: Db | undefined;

export async function getDb(): Promise<Db> {
  if (instance) return instance;

  if (config.databaseUrl) {
    const pool = new pg.Pool({
      connectionString: config.databaseUrl,
      // Supabase / most managed PG require TLS; allow self-signed chain.
      ssl: config.databaseUrl.includes('localhost') ? undefined : { rejectUnauthorized: false },
      max: 5,
    });
    instance = new PgDb(pool);
    log.info('db.connected', { kind: 'pg' });
  } else {
    const dir = process.env.PGLITE_DIR || './.data/pglite';
    mkdirSync(dirname(dir), { recursive: true }); // PGlite's own mkdir isn't recursive
    const lite = new PGlite(dir);
    await lite.waitReady;
    instance = new PgliteDb(lite);
    log.info('db.connected', { kind: 'pglite', dir });
  }
  return instance;
}

/** For tests: build an isolated in-memory PGlite Db (no shared singleton). */
export async function newMemoryDb(): Promise<Db> {
  const lite = new PGlite(); // in-memory
  await lite.waitReady;
  return new PgliteDb(lite);
}
