import type { Db } from '../db/client.js';
import type { NormalizedRecord } from '../core/types.js';
import { contentHash } from '../core/hash.js';
import { toCanonicalStatus } from '../metrics/statusMap.js';

export interface UpsertStats {
  upserted: number; // inserted or genuinely updated
  unchanged: number; // conflict where content_hash matched -> no-op
}

/**
 * Idempotent write of normalized records.
 *
 * Idempotency comes from two things working together:
 *   1. A UNIQUE key (source, record_type, source_id) + ON CONFLICT, so a repeat
 *      of the same record can only UPDATE the existing row, never insert a dup.
 *   2. A content hash guard in the conflict's WHERE clause, so a repeat with
 *      identical content does literally nothing (returns no row -> "unchanged").
 *
 * Running the same batch twice back-to-back yields {upserted: N, unchanged: N}
 * on the second run, and the row count in the table never grows.
 */
export async function upsertRecords(db: Db, records: NormalizedRecord[]): Promise<UpsertStats> {
  const stats: UpsertStats = { upserted: 0, unchanged: 0 };

  for (const rec of records) {
    const hash = contentHash({ occurredAt: rec.occurredAt, data: rec.data, transaction: rec.transaction ?? null });

    const res = await db.query<{ inserted: boolean }>(
      `INSERT INTO sync_records
         (source, record_type, source_id, content_hash, occurred_at, data, last_synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (source, record_type, source_id) DO UPDATE
         SET content_hash  = EXCLUDED.content_hash,
             occurred_at   = EXCLUDED.occurred_at,
             data          = EXCLUDED.data,
             last_synced_at = now()
         WHERE sync_records.content_hash <> EXCLUDED.content_hash
       RETURNING (xmax = 0) AS inserted`,
      [rec.source, rec.recordType, rec.sourceId, hash, rec.occurredAt, JSON.stringify(rec.data)],
    );

    // 0 rows returned => the WHERE guard suppressed the update => unchanged.
    if (res.rows.length === 0) {
      stats.unchanged += 1;
    } else {
      stats.upserted += 1;
    }

    // Financial records are additionally projected into the canonical
    // transactions table that the metrics service reads.
    if (rec.transaction) {
      await upsertTransaction(db, rec);
    }
  }

  return stats;
}

async function upsertTransaction(db: Db, rec: NormalizedRecord): Promise<void> {
  const t = rec.transaction!;
  const canonical = toCanonicalStatus(rec.source, t.rawStatus);
  const hash = contentHash({
    amountMinor: t.amountMinor,
    currency: t.currency,
    rawStatus: t.rawStatus,
    customer: t.customer,
    occurredAt: rec.occurredAt,
  });

  await db.query(
    `INSERT INTO transactions
       (source, source_id, amount_minor, currency, raw_status, canonical_status,
        customer, occurred_at, content_hash, last_synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (source, source_id) DO UPDATE
       SET amount_minor     = EXCLUDED.amount_minor,
           currency         = EXCLUDED.currency,
           raw_status       = EXCLUDED.raw_status,
           canonical_status = EXCLUDED.canonical_status,
           customer         = EXCLUDED.customer,
           occurred_at      = EXCLUDED.occurred_at,
           content_hash     = EXCLUDED.content_hash,
           last_synced_at   = now()
       WHERE transactions.content_hash <> EXCLUDED.content_hash`,
    [
      rec.source,
      rec.sourceId,
      t.amountMinor,
      t.currency.toLowerCase(),
      t.rawStatus,
      canonical,
      t.customer,
      rec.occurredAt ?? new Date().toISOString(),
      hash,
    ],
  );
}
