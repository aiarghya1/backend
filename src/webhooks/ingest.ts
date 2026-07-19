import type { Db } from '../db/client.js';
import type { NormalizedRecord } from '../core/types.js';
import { upsertRecords } from '../sync/upsert.js';
import { normalizeHubspotContact } from '../sources/hubspot.js';
import { normalizeStripeCharge } from '../sources/stripe.js';
import { normalizeGoogleEvent } from '../sources/googleCalendar.js';
import { normalizeInvoice } from '../sources/invoices.js';
import { log } from '../core/logger.js';

/** Maps a webhook `source` to the normalizer for its native payload shape. */
const NORMALIZERS: Record<string, (raw: any) => NormalizedRecord> = {
  hubspot: normalizeHubspotContact,
  stripe: normalizeStripeCharge,
  google_calendar: normalizeGoogleEvent,
  invoices: normalizeInvoice,
};

export const KNOWN_WEBHOOK_SOURCES = Object.keys(NORMALIZERS);

export interface WebhookResult {
  status: 'ingested' | 'duplicate';
  source: string;
  eventId: string;
  upserted: number;
  unchanged: number;
}

/**
 * Idempotent webhook ingest, with TWO layers of dedup:
 *
 *   1. Event-id dedup: if we've already recorded this eventId, we short-circuit
 *      and report "duplicate" without touching the data. This makes an at-least-
 *      once webhook delivery safe even for non-idempotent side effects.
 *
 *   2. Content dedup: even a brand-new eventId carrying an already-seen record
 *      lands via the same idempotent upsert, so nothing is ever duplicated.
 *
 * Result: firing the same webhook twice never produces a second row.
 */
export async function ingestWebhook(
  db: Db,
  source: string,
  eventId: string,
  payload: unknown,
): Promise<WebhookResult> {
  const normalize = NORMALIZERS[source];
  if (!normalize) {
    throw new Error(`unknown webhook source '${source}' (known: ${KNOWN_WEBHOOK_SOURCES.join(', ')})`);
  }

  // Layer 1: has this exact event already been processed?
  const claim = await db.query<{ event_id: string }>(
    `INSERT INTO webhook_events (event_id, source)
     VALUES ($1, $2)
     ON CONFLICT (event_id) DO NOTHING
     RETURNING event_id`,
    [`${source}:${eventId}`, source],
  );
  if (claim.rows.length === 0) {
    log.info('webhook.duplicate', { source, eventId });
    return { status: 'duplicate', source, eventId, upserted: 0, unchanged: 0 };
  }

  // Normalize + Layer 2: idempotent upsert (throws if payload is garbage).
  const record = normalize(payload);
  const stats = await upsertRecords(db, [record]);
  log.info('webhook.ingested', { source, eventId, ...stats });
  return { status: 'ingested', source, eventId, upserted: stats.upserted, unchanged: stats.unchanged };
}
