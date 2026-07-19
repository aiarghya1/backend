import type { Db } from '../db/client.js';
import { COLLECTED, CANONICAL_STATUSES, type CanonicalStatus } from './statusMap.js';

/**
 * THE revenue number. This module is the one and only place that sums
 * "collected" money. Both the summary endpoint and the breakdown endpoint call
 * into here and share ONE SQL predicate (`WHERE_COLLECTED`), so the two views
 * are computed the same way and cannot drift.
 *
 * If you are about to write another `SUM(amount_minor)` somewhere else: don't.
 * The drift guard test (test/drift.guard.test.ts) fails the build if a second
 * summation appears outside this file.
 */

export type Granularity = 'day' | 'week' | 'month';
export const GRANULARITIES: Granularity[] = ['day', 'week', 'month'];

export interface RevenueRange {
  /** ISO timestamp, inclusive. */
  from: string;
  /** ISO timestamp, EXCLUSIVE. Half-open [from, to) so buckets tile exactly. */
  to: string;
}

export interface RevenueSummary extends RevenueRange {
  collectedMinor: number;
  currency: string;
  count: number;
}

export interface RevenueBucket {
  periodStart: string;
  collectedMinor: number;
  count: number;
}

// The single canonical predicate. $1 = collected status, $2 = from, $3 = to.
// Half-open on the upper bound so day/week/month buckets sum back to the total.
const WHERE_COLLECTED = `canonical_status = $1 AND occurred_at >= $2 AND occurred_at < $3`;

/** Summary view: one total for the range. */
export async function collectedRevenue(db: Db, range: RevenueRange): Promise<RevenueSummary> {
  const { rows } = await db.query<{ minor: string | number; count: string | number }>(
    `SELECT COALESCE(SUM(amount_minor), 0) AS minor, COUNT(*) AS count
       FROM transactions
      WHERE ${WHERE_COLLECTED}`,
    [COLLECTED, range.from, range.to],
  );
  const row = rows[0]!;
  return {
    from: range.from,
    to: range.to,
    currency: 'usd',
    collectedMinor: Number(row.minor),
    count: Number(row.count),
  };
}

/** Breakdown view: the SAME total, bucketed by day / week / month. */
export async function collectedRevenueBreakdown(
  db: Db,
  range: RevenueRange,
  granularity: Granularity,
): Promise<RevenueBucket[]> {
  const { rows } = await db.query<{ period_start: string; minor: string | number; count: string | number }>(
    `SELECT date_trunc($4, occurred_at) AS period_start,
            COALESCE(SUM(amount_minor), 0) AS minor,
            COUNT(*) AS count
       FROM transactions
      WHERE ${WHERE_COLLECTED}
      GROUP BY 1
      ORDER BY 1`,
    [COLLECTED, range.from, range.to, granularity],
  );
  return rows.map((r) => ({
    periodStart: new Date(r.period_start).toISOString(),
    collectedMinor: Number(r.minor),
    count: Number(r.count),
  }));
}

/**
 * Runtime invariant: the breakdown must sum back to the summary, exactly.
 * Exposed so a route (or a test) can assert the two views agree for any range.
 */
export async function assertViewsAgree(
  db: Db,
  range: RevenueRange,
  granularity: Granularity,
): Promise<{ agree: true; total: number }> {
  const summary = await collectedRevenue(db, range);
  const buckets = await collectedRevenueBreakdown(db, range, granularity);
  const bucketTotal = buckets.reduce((s, b) => s + b.collectedMinor, 0);
  const bucketCount = buckets.reduce((s, b) => s + b.count, 0);
  if (bucketTotal !== summary.collectedMinor || bucketCount !== summary.count) {
    throw new Error(
      `revenue views disagree: summary=${summary.collectedMinor}/${summary.count} ` +
        `breakdown=${bucketTotal}/${bucketCount} (range ${range.from}..${range.to}, ${granularity})`,
    );
  }
  return { agree: true, total: summary.collectedMinor };
}

/**
 * Operational transparency: how every raw status maps, and how much money sits
 * under each canonical bucket. Surfaces any 'unknown' statuses — i.e. new source
 * vocabulary the allow-list hasn't classified — so they get noticed instead of
 * silently dropped or (worse) counted.
 */
export async function statusAudit(db: Db): Promise<{
  canonicalStatuses: CanonicalStatus[];
  byRawStatus: Array<{ source: string; rawStatus: string; canonicalStatus: string; count: number; totalMinor: number }>;
}> {
  const { rows } = await db.query<{
    source: string;
    raw_status: string;
    canonical_status: string;
    count: string | number;
    total_minor: string | number;
  }>(
    `SELECT source, raw_status, canonical_status,
            COUNT(*) AS count, COALESCE(SUM(amount_minor),0) AS total_minor
       FROM transactions
      GROUP BY source, raw_status, canonical_status
      ORDER BY source, canonical_status, raw_status`,
  );
  return {
    canonicalStatuses: [...CANONICAL_STATUSES],
    byRawStatus: rows.map((r) => ({
      source: r.source,
      rawStatus: r.raw_status,
      canonicalStatus: r.canonical_status,
      count: Number(r.count),
      totalMinor: Number(r.total_minor),
    })),
  };
}
