/** The one normalized record shape every source is flattened into. */
export interface NormalizedRecord {
  source: string;
  recordType: 'contact' | 'payment' | 'invoice' | 'event';
  /** Stable id within the source. Half of the idempotency key. */
  sourceId: string;
  /** ISO-8601 timestamp of when the thing happened, or null if none. */
  occurredAt: string | null;
  /** Normalized, source-agnostic fields. */
  data: Record<string, unknown>;
  /**
   * Present only for financial records (payments, invoices). When set, the
   * record is ALSO projected into the canonical `transactions` table that
   * the metrics service reads. `rawStatus` is the source's own word for the
   * state; the canonical mapping happens at write time.
   */
  transaction?: {
    amountMinor: number; // integer minor units (cents)
    currency: string;
    rawStatus: string;
    customer: string | null;
  };
}

export interface FetchResult {
  records: NormalizedRecord[];
  /** Opaque cursor to pass to the next incremental fetch, or null. */
  nextCursor: string | null;
}

/**
 * A data source. Every source exposes the same two verbs; the pipeline does
 * not know or care whether the implementation is a real API or seeded data.
 */
export interface Source {
  readonly name: string;
  readonly recordType: NormalizedRecord['recordType'];
  /** Fetch "what changed since cursor". Throws StaleCursorError if rejected. */
  fetchIncremental(cursor: string): Promise<FetchResult>;
  /** Fetch everything (used for first run and stale-cursor backfill). */
  fetchFull(): Promise<FetchResult>;
}
