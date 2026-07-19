import type { FetchResult, NormalizedRecord, Source } from '../core/types.js';
import { throwIfDown, throwIfStale, wantsGarbage } from './faults.js';
import { mockInvoices, type RawInvoice } from './mockData.js';

const NAME = 'invoices';

/**
 * A second finance source with a DIFFERENT field vocabulary and status words
 * than Stripe (`total_cents` vs `amount`, `state` vs `status`, "paid"/
 * "completed"/"void" vs "succeeded"/"refunded"). It exists to prove the
 * metrics allow-list unifies vocabularies rather than special-casing Stripe.
 *
 * Mock-only (represents an internal billing system); no external API.
 */
export function normalizeInvoice(inv: RawInvoice): NormalizedRecord {
  if (!inv || !inv.invoice_id || typeof inv.total_cents !== 'number') {
    throw new Error(`invoices: malformed invoice ${JSON.stringify(inv)?.slice(0, 120)}`);
  }
  return {
    source: NAME,
    recordType: 'invoice',
    sourceId: inv.invoice_id,
    occurredAt: inv.issued_at,
    data: {
      total: inv.total_cents,
      currency: inv.currency_code,
      state: inv.state,
      client: inv.client,
    },
    transaction: {
      amountMinor: inv.total_cents,
      currency: inv.currency_code,
      rawStatus: inv.state,
      customer: inv.client,
    },
  };
}

function toResult(invoices: RawInvoice[], sinceIso: string | null): FetchResult {
  const filtered = sinceIso
    ? invoices.filter((i) => new Date(i.issued_at).getTime() > new Date(sinceIso).getTime())
    : invoices;
  const records = filtered.map(normalizeInvoice);
  const maxIssued = invoices.reduce<string | null>((m, i) => {
    return m === null || new Date(i.issued_at) > new Date(m) ? i.issued_at : m;
  }, sinceIso);
  return { records, nextCursor: maxIssued };
}

export function createInvoicesSource(): Source {
  return {
    name: NAME,
    recordType: 'invoice',

    async fetchIncremental(cursor: string): Promise<FetchResult> {
      throwIfDown(NAME);
      throwIfStale(NAME);
      return toResult(injectGarbage(mockInvoices()), cursor);
    },

    async fetchFull(): Promise<FetchResult> {
      throwIfDown(NAME);
      return toResult(injectGarbage(mockInvoices()), null);
    },
  };
}

function injectGarbage(invoices: RawInvoice[]): RawInvoice[] {
  if (!wantsGarbage(NAME)) return invoices;
  // Fresh `issued_at` so it passes the incremental filter and hits the normalizer.
  // @ts-expect-error deliberately malformed to exercise the failure path
  const bad: RawInvoice = { invoice_id: null, total_cents: 'nope', issued_at: new Date().toISOString() };
  return [...invoices, bad];
}
