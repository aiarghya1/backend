import { describe, it, expect } from 'vitest';
import { freshDb, payment } from './helpers.js';
import { upsertRecords } from '../src/sync/upsert.js';
import {
  collectedRevenue,
  collectedRevenueBreakdown,
  assertViewsAgree,
  GRANULARITIES,
} from '../src/metrics/revenue.js';
import { toCanonicalStatus } from '../src/metrics/statusMap.js';

/** Seed a spread of transactions across sources, statuses and dates. */
async function seedMixed(db: Awaited<ReturnType<typeof freshDb>>) {
  const recs = [
    // stripe vocab
    payment('s1', 4200, 'succeeded', '2026-01-03T10:00:00Z'),
    payment('s2', 9900, 'succeeded', '2026-01-18T10:00:00Z'),
    payment('s3', 1500, 'pending', '2026-01-20T10:00:00Z'),
    payment('s4', 5000, 'failed', '2026-02-01T10:00:00Z'),
    payment('s5', 3300, 'refunded', '2026-02-10T10:00:00Z'),
    payment('s6', 8800, 'disputed', '2026-02-15T10:00:00Z'), // unknown -> excluded
    // invoices vocab (different words, same meaning)
    payment('i1', 25000, 'paid', '2026-01-05T10:00:00Z', 'invoices'),
    payment('i2', 18000, 'completed', '2026-02-20T10:00:00Z', 'invoices'),
    payment('i3', 12000, 'void', '2026-02-22T10:00:00Z', 'invoices'), // voided -> excluded
  ];
  await upsertRecords(db, recs);
}

const WIDE = { from: '2026-01-01T00:00:00Z', to: '2026-03-01T00:00:00Z' };

describe('collected revenue (allow-list)', () => {
  it('counts only allow-listed statuses; unknown/new statuses never leak in', async () => {
    const db = await freshDb();
    await seedMixed(db);
    const summary = await collectedRevenue(db, WIDE);
    // collected: s1+s2 (14100) + i1+i2 (43000) = 57100 over 4 rows.
    expect(summary.collectedMinor).toBe(57100);
    expect(summary.count).toBe(4);
  });

  it("an unrecognised status maps to 'unknown', not 'collected'", () => {
    expect(toCanonicalStatus('stripe', 'disputed')).toBe('unknown');
    expect(toCanonicalStatus('stripe', 'succeeded')).toBe('collected');
    expect(toCanonicalStatus('invoices', 'completed')).toBe('collected');
    expect(toCanonicalStatus('anything', 'brand_new_status_2027')).toBe('unknown');
  });
});

describe('summary and breakdown never drift', () => {
  it('breakdown always sums back to the summary, for every granularity', async () => {
    const db = await freshDb();
    await seedMixed(db);
    for (const g of GRANULARITIES) {
      const summary = await collectedRevenue(db, WIDE);
      const buckets = await collectedRevenueBreakdown(db, WIDE, g);
      const total = buckets.reduce((s, b) => s + b.collectedMinor, 0);
      const count = buckets.reduce((s, b) => s + b.count, 0);
      expect(total).toBe(summary.collectedMinor);
      expect(count).toBe(summary.count);
    }
  });

  it('the two views agree across many random sub-ranges', async () => {
    const db = await freshDb();
    await seedMixed(db);
    const start = new Date('2026-01-01T00:00:00Z').getTime();
    for (let n = 0; n < 40; n++) {
      const a = start + Math.floor(Math.random() * 60) * 86_400_000;
      const b = a + (1 + Math.floor(Math.random() * 30)) * 86_400_000;
      const range = { from: new Date(a).toISOString(), to: new Date(b).toISOString() };
      const g = GRANULARITIES[n % GRANULARITIES.length]!;
      // assertViewsAgree throws if they ever disagree.
      await expect(assertViewsAgree(db, range, g)).resolves.toMatchObject({ agree: true });
    }
  });

  it('adding a NEW source with a NEW collected word keeps both views in sync', async () => {
    const db = await freshDb();
    await seedMixed(db);
    // A brand-new source using "settled" (already allow-listed as collected).
    await upsertRecords(db, [payment('n1', 7777, 'settled', '2026-02-05T10:00:00Z', 'newbank')]);
    const summary = await collectedRevenue(db, WIDE);
    expect(summary.collectedMinor).toBe(57100 + 7777);
    // Views still agree after the addition.
    await expect(assertViewsAgree(db, WIDE, 'week')).resolves.toMatchObject({ agree: true });
  });
});
