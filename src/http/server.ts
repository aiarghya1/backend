import express, { type NextFunction, type Request, type Response } from 'express';
import type { Db } from '../db/client.js';
import { config } from '../config.js';
import { log } from '../core/logger.js';
import { getSources } from '../sources/index.js';
import { runSync } from '../sync/pipeline.js';
import { ingestWebhook, KNOWN_WEBHOOK_SOURCES } from '../webhooks/ingest.js';
import {
  collectedRevenue,
  collectedRevenueBreakdown,
  assertViewsAgree,
  statusAudit,
  GRANULARITIES,
  type Granularity,
  type RevenueRange,
} from '../metrics/revenue.js';

/** Wrap an async handler so thrown errors become clean 4xx/5xx JSON. */
function h(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
}

/** Require the shared API key on mutating endpoints. */
function requireApiKey(req: Request, res: Response, next: NextFunction): void {
  if (req.header('x-api-key') !== config.apiKey) {
    res.status(401).json({ error: 'missing or invalid x-api-key' });
    return;
  }
  next();
}

/** Parse ?from & ?to into a half-open range. Defaults to the last 90 days. */
function parseRange(req: Request): RevenueRange {
  const now = new Date();
  const to = req.query.to ? new Date(String(req.query.to)) : now;
  const from = req.query.from
    ? new Date(String(req.query.from))
    : new Date(now.getTime() - 90 * 86_400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    throw new HttpError(400, 'from/to must be valid ISO dates');
  }
  if (from >= to) throw new HttpError(400, 'from must be before to');
  return { from: from.toISOString(), to: to.toISOString() };
}

function parseGranularity(req: Request): Granularity {
  const g = String(req.query.granularity ?? 'day');
  if (!GRANULARITIES.includes(g as Granularity)) {
    throw new HttpError(400, `granularity must be one of ${GRANULARITIES.join(', ')}`);
  }
  return g as Granularity;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function buildServer(db: Db) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // --- health --------------------------------------------------------------
  app.get('/health', h(async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ ok: true, db: db.kind });
  }));

  // --- Problem 1: sync -----------------------------------------------------

  // Trigger a full sync pass over all sources. Idempotent — safe to re-run.
  app.post('/sync', requireApiKey, h(async (_req, res) => {
    const results = await runSync(db, getSources());
    const anyFailed = results.some((r) => r.status === 'failed');
    // 207-ish semantics: 200 even if a source failed, because the others landed.
    res.status(200).json({ ok: !anyFailed, results });
  }));

  // Recent per-source run history (shows resilience + fallbacks).
  app.get('/sync/runs', h(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 20), 100);
    const { rows } = await db.query(
      `SELECT source, mode, status, fetched, upserted, unchanged, fell_back, error,
              started_at, finished_at
         FROM sync_runs ORDER BY started_at DESC, id DESC LIMIT $1`,
      [limit],
    );
    res.json({ runs: rows });
  }));

  // Inspect normalized records.
  app.get('/records', h(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 50), 500);
    const conds: string[] = [];
    const params: unknown[] = [];
    if (req.query.source) {
      params.push(String(req.query.source));
      conds.push(`source = $${params.length}`);
    }
    if (req.query.type) {
      params.push(String(req.query.type));
      conds.push(`record_type = $${params.length}`);
    }
    params.push(limit);
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const { rows } = await db.query(
      `SELECT source, record_type, source_id, occurred_at, data, last_synced_at
         FROM sync_records ${where} ORDER BY occurred_at DESC NULLS LAST LIMIT $${params.length}`,
      params,
    );
    res.json({ count: rows.length, records: rows });
  }));

  // --- webhooks (idempotent ingest) ---------------------------------------

  // POST /webhooks/:source  body: { eventId, data: <native payload> }
  app.post('/webhooks/:source', requireApiKey, h(async (req, res) => {
    const source = req.params.source ?? '';
    if (!KNOWN_WEBHOOK_SOURCES.includes(source)) {
      throw new HttpError(400, `unknown source; known: ${KNOWN_WEBHOOK_SOURCES.join(', ')}`);
    }
    const eventId = String(req.body?.eventId ?? '');
    if (!eventId) throw new HttpError(400, 'body.eventId is required');
    if (req.body?.data === undefined) throw new HttpError(400, 'body.data (native payload) is required');
    const result = await ingestWebhook(db, source, eventId, req.body.data);
    res.json(result);
  }));

  // --- Problem 2: metrics --------------------------------------------------

  // Summary view: one collected-revenue number for the range.
  app.get('/metrics/revenue/summary', h(async (req, res) => {
    const range = parseRange(req);
    const summary = await collectedRevenue(db, range);
    res.json({ ...summary, collected: fmt(summary.collectedMinor, summary.currency) });
  }));

  // Breakdown view: the SAME number bucketed by day/week/month.
  app.get('/metrics/revenue/breakdown', h(async (req, res) => {
    const range = parseRange(req);
    const granularity = parseGranularity(req);
    const buckets = await collectedRevenueBreakdown(db, range, granularity);
    const total = buckets.reduce((s, b) => s + b.collectedMinor, 0);
    res.json({
      ...range,
      granularity,
      total: { collectedMinor: total, collected: fmt(total, 'usd') },
      buckets,
    });
  }));

  // Consistency proof: asserts the two views agree for the given range.
  app.get('/metrics/revenue/audit', h(async (req, res) => {
    const range = parseRange(req);
    const granularity = parseGranularity(req);
    const agreement = await assertViewsAgree(db, range, granularity);
    const statuses = await statusAudit(db);
    res.json({ range, granularity, viewsAgree: agreement.agree, total: agreement.total, statuses });
  }));

  // --- error handling ------------------------------------------------------
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof Error ? err.message : 'internal error';
    if (status >= 500) log.error('http.error', { message });
    res.status(status).json({ error: message });
  });

  return app;
}

/** Minor units -> human string, e.g. 4200 -> "$42.00". */
function fmt(minor: number, currency: string): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const symbol = currency.toLowerCase() === 'usd' ? '$' : '';
  return `${sign}${symbol}${(abs / 100).toFixed(2)} ${currency.toUpperCase()}`.trim();
}
