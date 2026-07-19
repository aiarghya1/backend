import { describe, it, expect } from 'vitest';
import { freshDb } from './helpers.js';
import { ingestWebhook } from '../src/webhooks/ingest.js';

const stripeCharge = {
  id: 'ch_hook_1',
  amount: 5555,
  currency: 'usd',
  status: 'succeeded',
  created: 1_760_000_000,
  customer: 'cus_9',
  refunded: false,
};

describe('idempotent webhook ingest', () => {
  it('a repeated delivery (same eventId) is a no-op', async () => {
    const db = await freshDb();

    const first = await ingestWebhook(db, 'stripe', 'evt_1', stripeCharge);
    expect(first.status).toBe('ingested');
    expect(first.upserted).toBe(1);

    const second = await ingestWebhook(db, 'stripe', 'evt_1', stripeCharge);
    expect(second.status).toBe('duplicate');

    const rows = await db.query<{ n: string }>('SELECT COUNT(*) AS n FROM transactions');
    expect(Number(rows.rows[0]!.n)).toBe(1);
  });

  it('a new eventId carrying an already-seen record still does not duplicate', async () => {
    const db = await freshDb();
    await ingestWebhook(db, 'stripe', 'evt_1', stripeCharge);
    // Different event id, identical underlying charge.
    const again = await ingestWebhook(db, 'stripe', 'evt_2', stripeCharge);
    expect(again.status).toBe('ingested');
    expect(again.unchanged).toBe(1); // content hash matched -> no-op update

    const rows = await db.query<{ n: string }>('SELECT COUNT(*) AS n FROM transactions');
    expect(Number(rows.rows[0]!.n)).toBe(1);
  });

  it('garbage payload is rejected', async () => {
    const db = await freshDb();
    await expect(ingestWebhook(db, 'stripe', 'evt_bad', { id: null })).rejects.toThrow(/malformed/);
  });
});
