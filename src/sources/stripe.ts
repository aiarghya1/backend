import type { FetchResult, NormalizedRecord, Source } from '../core/types.js';
import { config } from '../config.js';
import { SourceUnavailableError, StaleCursorError } from '../sync/errors.js';
import { throwIfDown, throwIfStale, wantsGarbage } from './faults.js';
import { mockStripeCharges, type StripeCharge } from './mockData.js';

const NAME = 'stripe';

/** Stripe charge (native shape) -> normalized record + transaction projection. */
export function normalizeStripeCharge(ch: StripeCharge): NormalizedRecord {
  if (!ch || !ch.id || typeof ch.amount !== 'number') {
    throw new Error(`stripe: malformed charge ${JSON.stringify(ch)?.slice(0, 120)}`);
  }
  const occurredAt = new Date(ch.created * 1000).toISOString();
  // A refunded charge reports status "succeeded" but refunded=true; surface the
  // refund as the raw status so the allow-list classifies it correctly.
  const rawStatus = ch.refunded ? 'refunded' : ch.status;
  return {
    source: NAME,
    recordType: 'payment',
    sourceId: ch.id,
    occurredAt,
    data: {
      amount: ch.amount,
      currency: ch.currency,
      status: ch.status,
      refunded: ch.refunded,
      customer: ch.customer,
    },
    transaction: {
      amountMinor: ch.amount,
      currency: ch.currency,
      rawStatus,
      customer: ch.customer,
    },
  };
}

async function fetchReal(createdGt: number | null): Promise<StripeCharge[]> {
  // Stripe list API. `created[gt]` gives incremental-by-time; a real cursor
  // would page with starting_after, kept simple here for the demo.
  const key = config.stripe.secretKey!;
  const params = new URLSearchParams({ limit: '100' });
  if (createdGt) params.set('created[gt]', String(createdGt));
  let res: { data?: StripeCharge[] };
  try {
    const r = await fetch(`https://api.stripe.com/v1/charges?${params.toString()}`, {
      headers: { authorization: `Bearer ${key}` },
    });
    if (r.status === 401) {
      // Expired / revoked key behaves like a stale-auth condition -> backfill.
      throw new StaleCursorError(NAME, 'stripe returned 401 (key/auth expired)');
    }
    if (!r.ok) {
      throw new SourceUnavailableError(NAME, `stripe HTTP ${r.status}`);
    }
    res = (await r.json()) as { data?: StripeCharge[] };
  } catch (err) {
    if (err instanceof StaleCursorError || err instanceof SourceUnavailableError) throw err;
    throw new SourceUnavailableError(NAME, 'network error calling stripe', err);
  }
  return res.data ?? [];
}

function toResult(charges: StripeCharge[], sinceUnix: number | null): FetchResult {
  const filtered = sinceUnix ? charges.filter((c) => c.created > sinceUnix) : charges;
  const records = filtered.map(normalizeStripeCharge);
  const maxCreated = charges.reduce((m, c) => Math.max(m, c.created), sinceUnix ?? 0);
  return { records, nextCursor: maxCreated ? String(maxCreated) : null };
}

export function createStripeSource(): Source {
  const useReal = !!config.stripe.secretKey && !config.forceMocks;

  return {
    name: NAME,
    recordType: 'payment',

    async fetchIncremental(cursor: string): Promise<FetchResult> {
      throwIfDown(NAME);
      throwIfStale(NAME);
      const since = Number(cursor) || null;
      const charges = useReal ? await fetchReal(since) : injectGarbage(mockStripeCharges());
      return toResult(charges, since);
    },

    async fetchFull(): Promise<FetchResult> {
      throwIfDown(NAME);
      const charges = useReal ? await fetchReal(null) : injectGarbage(mockStripeCharges());
      return toResult(charges, null);
    },
  };
}

function injectGarbage(charges: StripeCharge[]): StripeCharge[] {
  if (!wantsGarbage(NAME)) return charges;
  // Fresh `created` so it passes the incremental filter and hits the normalizer.
  // @ts-expect-error deliberately malformed to exercise the failure path
  const bad: StripeCharge = { id: null, amount: 'oops', created: Math.floor(Date.now() / 1000) };
  return [...charges, bad];
}
