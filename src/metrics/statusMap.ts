/**
 * THE canonical status vocabulary and the ONE definition of "collected".
 *
 * This file is intentionally the single place where raw source statuses are
 * translated into our canonical vocabulary. Do not re-implement status
 * classification anywhere else — `revenue.ts` and the write path both call
 * `toCanonicalStatus`, and the drift tests assert this module is the only
 * definition of the collected allow-list.
 *
 * IMPORTANT: this is an ALLOW-LIST, not an exclusion list. We enumerate the
 * raw statuses that DO mean money-in-hand. Anything we have not explicitly
 * mapped becomes 'unknown' and is therefore NOT counted as revenue. A new or
 * surprising status from a source can never silently inflate revenue; it shows
 * up as 'unknown' and forces a human to classify it.
 */

export const CANONICAL_STATUSES = [
  'collected',
  'pending',
  'refunded',
  'failed',
  'voided',
  'unknown',
] as const;

export type CanonicalStatus = (typeof CANONICAL_STATUSES)[number];

/** The one canonical status that counts as revenue. */
export const COLLECTED: CanonicalStatus = 'collected';

/**
 * The allow-list, expressed as canonical -> the raw words that mean it.
 * Read top-down: "these raw statuses, and only these, mean collected."
 */
const RAW_BY_CANONICAL: Record<Exclude<CanonicalStatus, 'unknown'>, string[]> = {
  collected: ['paid', 'succeeded', 'completed', 'captured', 'settled'],
  pending: ['pending', 'processing', 'requires_capture', 'requires_action', 'authorized', 'open'],
  refunded: ['refunded', 'partially_refunded'],
  failed: ['failed', 'requires_payment_method', 'uncollectible', 'declined', 'expired'],
  voided: ['voided', 'void', 'canceled', 'cancelled'],
};

/** Flattened rawLower -> canonical lookup, built once. */
const DEFAULT_MAP: Record<string, CanonicalStatus> = (() => {
  const map: Record<string, CanonicalStatus> = {};
  for (const [canonical, raws] of Object.entries(RAW_BY_CANONICAL)) {
    for (const raw of raws) map[raw] = canonical as CanonicalStatus;
  }
  return map;
})();

/**
 * Per-source overrides for cases where the same word means different things in
 * different systems. Keep these minimal — they exist so a genuine vocabulary
 * clash doesn't force a wrong global choice.
 */
const SOURCE_OVERRIDES: Record<string, Record<string, CanonicalStatus>> = {
  // e.g. if some source used "closed" to mean collected:
  // ledger: { closed: 'collected' },
};

/** Translate a raw source status into our canonical vocabulary. */
export function toCanonicalStatus(source: string, rawStatus: string): CanonicalStatus {
  const raw = rawStatus.trim().toLowerCase();
  const override = SOURCE_OVERRIDES[source]?.[raw];
  if (override) return override;
  return DEFAULT_MAP[raw] ?? 'unknown';
}

export function isCollected(source: string, rawStatus: string): boolean {
  return toCanonicalStatus(source, rawStatus) === COLLECTED;
}
