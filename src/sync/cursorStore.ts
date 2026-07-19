import type { Db } from '../db/client.js';

/** Persistence for per-source incremental cursors. */

export async function getCursor(db: Db, source: string): Promise<string | null> {
  const res = await db.query<{ cursor: string | null }>(
    `SELECT cursor FROM sync_cursors WHERE source = $1`,
    [source],
  );
  return res.rows[0]?.cursor ?? null;
}

export async function setCursor(db: Db, source: string, cursor: string | null): Promise<void> {
  await db.query(
    `INSERT INTO sync_cursors (source, cursor, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (source) DO UPDATE SET cursor = EXCLUDED.cursor, updated_at = now()`,
    [source, cursor],
  );
}

/** Called when a cursor goes stale, right before a full backfill. */
export async function clearCursor(db: Db, source: string): Promise<void> {
  await db.query(`DELETE FROM sync_cursors WHERE source = $1`, [source]);
}
