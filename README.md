# Sync Pipeline + Drift-Proof Revenue Metrics

A backend that solves two problems from one spine (normalized records → Postgres):

1. **A sync pipeline that doesn't lie or duplicate data.** Ingests three differently-shaped
   sources (HubSpot CRM, Stripe payments, Google Calendar events — plus a second finance
   source) into one normalized schema. It writes idempotently, falls back to a full backfill
   when an incremental cursor goes stale, and keeps going when one source is down or returns
   garbage so the others still land.
2. **One revenue number that never drifts.** A single metrics service computes "total revenue
   collected" over any date range using **one canonical definition** and an **allow-list** of
   statuses that count. The same number is exposed through a summary view and a
   day/week/month breakdown view, and the two are structurally prevented from disagreeing.

Everything runs locally with **zero external accounts**: an embedded Postgres (PGlite) and
deterministic mock sources stand in until you provide real credentials. Provide a
`DATABASE_URL` and API keys and the exact same code talks to Supabase, Stripe, HubSpot, and
Google Calendar.

---

## Quickstart (no accounts, no setup)

```bash
npm install
npm run migrate     # create the schema (embedded PGlite at ./.data)
npm run seed        # full sync from all sources (mock data by default)
npm run dev         # start the API on http://localhost:3000
```

Then:

```bash
curl localhost:3000/health
curl "localhost:3000/metrics/revenue/summary"
curl "localhost:3000/metrics/revenue/breakdown?granularity=week"
```

Run the tests (idempotency, resilience, stale-cursor fallback, view-consistency, drift guard):

```bash
npm test
```

---

## Architecture

```
                          ┌──────────── sources (same Source interface) ────────────┐
  HubSpot ─ contacts      │  fetchIncremental(cursor)  |  fetchFull()               │
  Stripe  ─ payments  ───▶│  each normalizes its own native shape → NormalizedRecord│
  Google  ─ events        │  real API if creds present, else deterministic mock     │
  Invoices─ invoices      └─────────────────────────────────────────────────────────┘
                                              │
                                     runSync(pipeline)
                       per-source isolation · timeout · stale→full backfill
                                              │
                                    upsertRecords (idempotent)
                            ON CONFLICT + content-hash guard
                                              │
                    ┌─────────────────────────┴──────────────────────────┐
             sync_records (Problem 1)                          transactions (Problem 2)
        one normalized shape for all sources         canonical financial rows, allow-listed status
                                                                          │
                                                          metrics/revenue.ts — THE one summation
                                                          /summary  and  /breakdown  (always agree)
```

**Storage.** One `Db` abstraction (`src/db/client.ts`) with two backends behind an identical
`query()`/`exec()` API:

- No `DATABASE_URL` → **PGlite** (real Postgres compiled to WASM) persisted to `./.data`. Zero
  setup; used for local dev and tests.
- `DATABASE_URL` set → **`pg`** against Supabase/Render.

The SQL (jsonb, `ON CONFLICT`, `date_trunc`, `xmax`) is identical on both, so what you test
locally is what runs in production.

---

## Problem 1 — how each guarantee is met

| Requirement | Where | How |
|---|---|---|
| **Normalize different shapes** | `src/sources/*.ts` | Each source converts its native shape (`{properties:{...}}`, `{amount, created}`, `{start:{dateTime}}`, `{total_cents, state}`) into one `NormalizedRecord`. |
| **Incremental + full fetch** | `Source` interface | Every source exposes `fetchIncremental(cursor)` and `fetchFull()`. |
| **Stale cursor → full backfill** | `src/sync/pipeline.ts` | A `StaleCursorError` (mapped from HTTP 410 / expired token) clears the cursor and re-runs as a full backfill instead of losing data. |
| **Idempotent writes** | `src/sync/upsert.ts` | UNIQUE `(source, record_type, source_id)` + `ON CONFLICT`, guarded by a **content hash** so an identical repeat is a literal no-op. Webhooks add a second layer: an `event_id` dedup log. |
| **One source down/garbage doesn't wedge the run** | `src/sync/pipeline.ts` | Each source runs in its own try/catch with a timeout. Failures are recorded to `sync_runs`; the other sources still commit. |

### Trigger the failure modes yourself

Fault injection is env-driven (see `src/sources/faults.ts`):

```bash
# Stale incremental cursor → automatic full backfill
FAULT_HUBSPOT=stale npm run sync

# One source down + one returning garbage → the other two still land
FAULT_STRIPE=down FAULT_GOOGLE_CALENDAR=garbage npm run sync

# Prove idempotency: run a full sync twice; the 2nd reports upserted=0
npm run seed && npm run seed
```

`npm run sync` prints a per-source table (status / mode / fellBack / upserted / unchanged /
error). The same history is queryable at `GET /sync/runs`.

---

## Problem 2 — one number that never drifts

- **One canonical definition, one allow-list.** `src/metrics/statusMap.ts` is the *only* place
  that classifies a raw status. It's an **allow-list**: we enumerate the raw words that mean
  collected (`paid`, `succeeded`, `completed`, `captured`, `settled`). Anything else — including
  a brand-new status a source invents tomorrow — maps to `unknown` and is **never** counted.
  (The seed data includes a Stripe `disputed` charge specifically to show it landing as
  `unknown`, not revenue.)
- **One summation.** `src/metrics/revenue.ts` holds the single `SUM(amount_minor)` query and a
  single `WHERE_COLLECTED` predicate. Both the summary and breakdown endpoints call into it.
- **The two views can't disagree.** The range is half-open `[from, to)`, so day/week/month
  buckets tile the summary exactly. `assertViewsAgree()` re-checks this at runtime
  (`GET /metrics/revenue/audit`) and in tests across 40 random ranges.
- **A second, divergent computation is caught.** `test/drift.guard.test.ts` fails the build if a
  `SUM(amount_minor)` appears anywhere outside `revenue.ts`, or the `'collected'` literal appears
  anywhere outside `statusMap.ts`. (Verified: planting either one turns the suite red.)

```bash
curl "localhost:3000/metrics/revenue/summary?from=2026-01-01&to=2026-08-01"
curl "localhost:3000/metrics/revenue/breakdown?from=2026-01-01&to=2026-08-01&granularity=day"
curl "localhost:3000/metrics/revenue/audit"     # viewsAgree + per-status audit (spot 'unknown')
```

---

## API reference

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /health` | – | Liveness + which DB backend is active. |
| `POST /sync` | `x-api-key` | Run a sync pass over all sources. Idempotent. |
| `GET /sync/runs?limit=` | – | Recent per-source run history. |
| `GET /records?source=&type=&limit=` | – | Inspect normalized records. |
| `POST /webhooks/:source` | `x-api-key` | Idempotent ingest. Body `{ "eventId": "...", "data": <native payload> }`. Sources: `stripe`, `hubspot`, `google_calendar`, `invoices`. |
| `GET /metrics/revenue/summary?from=&to=` | – | One collected-revenue total. |
| `GET /metrics/revenue/breakdown?from=&to=&granularity=day\|week\|month` | – | The same total, bucketed. |
| `GET /metrics/revenue/audit?from=&to=&granularity=` | – | Asserts the two views agree; returns per-raw-status audit. |

Mutating endpoints require header `x-api-key: <API_KEY>` (defaults to `dev-key` locally).
`from`/`to` default to the last 90 days.

### Webhook idempotency demo

```bash
BODY='{"eventId":"evt-1","data":{"id":"ch_1","amount":5555,"currency":"usd","status":"succeeded","created":1752000000,"customer":"cus_1","refunded":false}}'
curl -s -XPOST localhost:3000/webhooks/stripe -H 'x-api-key: dev-key' -H 'content-type: application/json' -d "$BODY"  # -> "ingested"
curl -s -XPOST localhost:3000/webhooks/stripe -H 'x-api-key: dev-key' -H 'content-type: application/json' -d "$BODY"  # -> "duplicate"
```

---

## Connecting real sources

All optional; see `.env.example`. Copy it to `.env` and fill in what you have — each source
independently uses its real API if credentialed, else its mock.

- **Stripe (payments):** test-mode secret key `STRIPE_SECRET_KEY=sk_test_...`
  (Dashboard → Developers → API keys). Seed test charges from the Stripe dashboard or CLI.
- **HubSpot (CRM):** Private App token `HUBSPOT_TOKEN=pat-...` with `crm.objects.contacts.read`.
- **Google Calendar (events):** OAuth access token `GOOGLE_ACCESS_TOKEN=ya29...`
  (scope `calendar.readonly`) and optionally `GOOGLE_CALENDAR_ID`.
- **Supabase (Postgres):** `DATABASE_URL` = Project Settings → Database → Connection string (URI).

---

## Deploy to Render (free tier)

`render.yaml` is a Blueprint that provisions the web service (and an optional 15-min sync cron).

1. Create a **Supabase** project. In **Project Settings → Database → Connection string**, pick
   the **Session pooler** tab (host looks like `aws-0-<region>.pooler.supabase.com`, port `5432`).
   > Use the **Session pooler**, not the *Direct connection* (which is IPv6-only and unreachable
   > from Render's free tier) and not the *Transaction pooler* (port 6543, which needs prepared
   > statements disabled). The session pooler is IPv4 and fully compatible with `node-postgres`.
   Copy that URI and put your DB password in place of `[YOUR-PASSWORD]`. TLS is handled
   automatically by the app (`ssl.rejectUnauthorized=false` for any non-localhost host).
2. Push this repo to GitHub. In Render: **New → Blueprint**, point it at the repo.
3. Set env vars in the Render dashboard (on **both** the web service and, if you keep it, the
   `sync-job` cron):
   - `DATABASE_URL` = the Session-pooler URI **(required for a durable deploy — PGlite on Render's
     free tier is ephemeral and resets on restart).**
   - Optionally `STRIPE_SECRET_KEY`, `HUBSPOT_TOKEN`, `GOOGLE_ACCESS_TOKEN`.
   - `API_KEY` is auto-generated by the blueprint (copy its value to call `/sync`).
4. Deploy. Render runs `npm install && npm run build`, then `npm start`, which migrates the
   schema on boot. Health check: `/health`.
5. Trigger a first sync: `curl -XPOST https://<your-app>.onrender.com/sync -H "x-api-key: <API_KEY>"`.

> **Verified:** the `pg`/Postgres path (multi-statement migration, `xmax` upsert detection,
> `date_trunc` breakdowns) was tested against a real Postgres 16 and returns identical results to
> the local PGlite backend — so what's above is the only Supabase-specific config you need.

---

## Tradeoffs & decisions

- **PGlite locally / `pg` in prod.** Lets the whole project run and be tested with zero setup
  while running the identical SQL dialect in production. Cost: PGlite is single-connection, so
  the local DB isn't a concurrency test — production Postgres is.
- **Mock sources behind the same interface.** The pipeline can't tell real from mock, so the
  correctness/failure logic is exercised deterministically without depending on live third-party
  state or rate limits. Real adapters share the exact normalizers the mocks feed.
- **Allow-list over exclusion-list, enforced twice.** Unknown statuses become `unknown` (never
  revenue), and the DB `CHECK` constraint only permits known canonical values. A new status
  surfaces in `/metrics/revenue/audit` instead of silently inflating the number.
- **Idempotency by natural key + content hash**, not by trusting the source to dedupe. Re-runs
  and double webhook deliveries are both safe.
- **Amounts in integer minor units; single currency.** Avoids float drift. Multi-currency
  aggregation is intentionally out of scope (all sample data is USD; currency is normalized to
  lowercase at write time).
- **Per-source, non-transactional upserts.** Partial progress within a source is fine because
  the write is idempotent — a re-run reconciles. This also sidesteps pooled-connection
  transaction limitations on Supabase's pgBouncer.
- **Cron-style resilience, not a queue.** For this scope a scheduled full/incremental pass plus
  idempotent webhooks is simpler and sufficient; a durable job queue would be the next step at
  higher volume.

---

## Sources & references

- **PGlite** (embedded Postgres/WASM) — <https://pglite.dev> · used for zero-setup local + test DB.
- **node-postgres (`pg`)** — <https://node-postgres.com> · production Postgres client.
- **Express** — <https://expressjs.com>.
- **Vitest** — <https://vitest.dev> · test runner.
- **Postgres `ON CONFLICT` / upserts** — <https://www.postgresql.org/docs/current/sql-insert.html>;
  the `xmax = 0` insert-vs-update trick is a well-known PG idiom (multiple Stack Overflow answers).
- **`date_trunc`** — <https://www.postgresql.org/docs/current/functions-datetime.html>.
- **Stripe API** (charges, statuses) — <https://docs.stripe.com/api/charges>.
- **HubSpot CRM Search API** — <https://developers.hubspot.com/docs/api/crm/search>.
- **Google Calendar incremental sync (syncToken / 410 handling)** — <https://developers.google.com/calendar/api/guides/sync>.
- **Supabase Postgres connection** — <https://supabase.com/docs/guides/database/connecting-to-postgres>.
- **Render Blueprints (`render.yaml`)** — <https://render.com/docs/blueprint-spec>.

## AI usage

This project was built with **Claude (Claude Code, Opus 4.8)** doing the implementation under
my direction — I specified the architecture decisions (stack, allow-list-not-exclusion,
PGlite-for-local, the drift-guard approach), and reviewed/verified each step (typecheck, the
end-to-end runs, and the failure-injection demos above). See `AI_USAGE.md` for details and the
conversation share link.
