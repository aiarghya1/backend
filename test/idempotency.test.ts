import { describe, it, expect } from 'vitest';
import { freshDb, payment } from './helpers.js';
import { upsertRecords } from '../src/sync/upsert.js';

describe('idempotent writes', () => {
  it('re-running the same batch never creates duplicate rows', async () => {
    const db = await freshDb();
    const batch = [
      payment('ch_1', 4200, 'succeeded', '2026-01-10T00:00:00Z'),
      payment('ch_2', 9900, 'pending', '2026-01-11T00:00:00Z'),
    ];

    const first = await upsertRecords(db, batch);
    expect(first).toEqual({ upserted: 2, unchanged: 0 });

    // Same batch again — must be a pure no-op.
    const second = await upsertRecords(db, batch);
    expect(second).toEqual({ upserted: 0, unchanged: 2 });

    const rows = await db.query<{ n: string }>('SELECT COUNT(*) AS n FROM sync_records');
    expect(Number(rows.rows[0]!.n)).toBe(2);
    const txns = await db.query<{ n: string }>('SELECT COUNT(*) AS n FROM transactions');
    expect(Number(txns.rows[0]!.n)).toBe(2);
  });

  it('a changed record updates in place (still no duplicate)', async () => {
    const db = await freshDb();
    await upsertRecords(db, [payment('ch_1', 4200, 'pending', '2026-01-10T00:00:00Z')]);
    // Same id, new status/amount -> update, not insert.
    const res = await upsertRecords(db, [payment('ch_1', 4200, 'succeeded', '2026-01-10T00:00:00Z')]);
    expect(res).toEqual({ upserted: 1, unchanged: 0 });

    const rows = await db.query<{ n: string }>('SELECT COUNT(*) AS n FROM transactions');
    expect(Number(rows.rows[0]!.n)).toBe(1);
    const status = await db.query<{ canonical_status: string }>(
      'SELECT canonical_status FROM transactions WHERE source_id = $1',
      ['ch_1'],
    );
    expect(status.rows[0]!.canonical_status).toBe('collected');
  });
});
