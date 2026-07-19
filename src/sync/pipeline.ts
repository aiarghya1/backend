import type { Db } from '../db/client.js';
import type { FetchResult, Source } from '../core/types.js';
import { log } from '../core/logger.js';
import { StaleCursorError } from './errors.js';
import { getCursor, setCursor, clearCursor } from './cursorStore.js';
import { upsertRecords } from './upsert.js';

export interface SourceRunResult {
  source: string;
  status: 'success' | 'failed';
  mode: 'incremental' | 'full';
  fellBack: boolean;
  fetched: number;
  upserted: number;
  unchanged: number;
  error?: string;
}

/**
 * Run one sync pass over all sources.
 *
 * Three guarantees this function is built around:
 *
 *  - Stale-cursor fallback: if an incremental fetch throws StaleCursorError
 *    (410 / expired token), we clear the cursor and do a FULL backfill instead
 *    of losing the changes we can no longer page to.
 *
 *  - Isolation: each source runs in its own try/catch. One source throwing,
 *    hanging past its timeout, or returning garbage cannot stop the others
 *    from landing their data. Failures are recorded, not propagated.
 *
 *  - Idempotency: the write path (upsertRecords) is safe to re-run, so a
 *    back-to-back second pass produces zero new rows.
 */
export async function runSync(db: Db, sources: Source[]): Promise<SourceRunResult[]> {
  const results: SourceRunResult[] = [];

  for (const source of sources) {
    results.push(await runOneSource(db, source));
  }

  const failed = results.filter((r) => r.status === 'failed').length;
  log.info('sync.run.complete', { sources: sources.length, failed });
  return results;
}

async function runOneSource(db: Db, source: Source): Promise<SourceRunResult> {
  const runId = await beginRun(db, source.name);
  let mode: 'incremental' | 'full' = 'full';
  let fellBack = false;

  try {
    const cursor = await getCursor(db, source.name);

    let fetch: FetchResult;
    if (cursor) {
      mode = 'incremental';
      try {
        fetch = await withTimeout(source.fetchIncremental(cursor), source.name);
      } catch (err) {
        if (err instanceof StaleCursorError) {
          // The cursor is dead. Do NOT lose data — clear it and backfill fully.
          log.warn('sync.cursor.stale', { source: source.name, reason: err.message });
          await clearCursor(db, source.name);
          mode = 'full';
          fellBack = true;
          fetch = await withTimeout(source.fetchFull(), source.name);
        } else {
          throw err;
        }
      }
    } else {
      // No cursor yet -> first run is always a full backfill.
      fetch = await withTimeout(source.fetchFull(), source.name);
    }

    const stats = await upsertRecords(db, fetch.records);
    await setCursor(db, source.name, fetch.nextCursor);

    const result: SourceRunResult = {
      source: source.name,
      status: 'success',
      mode,
      fellBack,
      fetched: fetch.records.length,
      upserted: stats.upserted,
      unchanged: stats.unchanged,
    };
    await finishRun(db, runId, result);
    log.info('sync.source.success', { ...result });
    return result;
  } catch (err) {
    // One source is down or returned garbage. Record it and keep going so the
    // other sources still land their data.
    const message = err instanceof Error ? err.message : String(err);
    const result: SourceRunResult = {
      source: source.name,
      status: 'failed',
      mode,
      fellBack,
      fetched: 0,
      upserted: 0,
      unchanged: 0,
      error: message,
    };
    await finishRun(db, runId, result);
    log.error('sync.source.failed', { source: source.name, mode, error: message });
    return result;
  }
}

/** Read at call time so tests (and ops) can tune it via env without a rebuild. */
function sourceTimeoutMs(): number {
  return Number(process.env.SOURCE_TIMEOUT_MS ?? 15000);
}

/** A hung source must not wedge the whole run. */
function withTimeout<T>(p: Promise<T>, source: string): Promise<T> {
  const ms = sourceTimeoutMs();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`source '${source}' timed out after ${ms}ms`)),
      ms,
    );
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function beginRun(db: Db, source: string): Promise<number> {
  const res = await db.query<{ id: number }>(
    `INSERT INTO sync_runs (source, mode, status) VALUES ($1, 'full', 'success') RETURNING id`,
    [source],
  );
  return res.rows[0]!.id;
}

async function finishRun(db: Db, id: number, r: SourceRunResult): Promise<void> {
  await db.query(
    `UPDATE sync_runs
        SET mode = $2, status = $3, fetched = $4, upserted = $5, unchanged = $6,
            fell_back = $7, error = $8, finished_at = now()
      WHERE id = $1`,
    [id, r.mode, r.status, r.fetched, r.upserted, r.unchanged, r.fellBack, r.error ?? null],
  );
}
