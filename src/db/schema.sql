-- Idempotent schema. Safe to run repeatedly (CREATE ... IF NOT EXISTS).
-- Works identically on PGlite (local) and Postgres/Supabase (prod).

-- Per-source incremental cursor. When a cursor goes stale the pipeline
-- clears it and falls back to a full backfill.
CREATE TABLE IF NOT EXISTS sync_cursors (
  source      TEXT PRIMARY KEY,
  cursor      TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Problem 1: one normalized shape for CRM / payments / calendar records.
-- Idempotency key: (source, record_type, source_id). Re-running a sync or a
-- webhook firing twice can only UPDATE the existing row, never insert a dup.
CREATE TABLE IF NOT EXISTS sync_records (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source        TEXT NOT NULL,
  record_type   TEXT NOT NULL,
  source_id     TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  occurred_at   TIMESTAMPTZ,
  data          JSONB NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, record_type, source_id)
);
CREATE INDEX IF NOT EXISTS sync_records_source_type_idx ON sync_records (source, record_type);

-- Problem 2: canonical financial rows from any number of source systems.
-- `raw_status` is whatever the source said; `canonical_status` is our mapping.
-- The CHECK is itself an allow-list: only known canonical values are storable.
CREATE TABLE IF NOT EXISTS transactions (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source           TEXT NOT NULL,
  source_id        TEXT NOT NULL,
  amount_minor     BIGINT NOT NULL,          -- integer minor units (e.g. cents)
  currency         TEXT NOT NULL,
  raw_status       TEXT NOT NULL,
  canonical_status TEXT NOT NULL
    CHECK (canonical_status IN ('collected','pending','refunded','failed','voided','unknown')),
  customer         TEXT,
  occurred_at      TIMESTAMPTZ NOT NULL,
  content_hash     TEXT NOT NULL,
  first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_synced_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, source_id)
);
CREATE INDEX IF NOT EXISTS transactions_occurred_idx ON transactions (occurred_at);
CREATE INDEX IF NOT EXISTS transactions_canonical_idx ON transactions (canonical_status);

-- Webhook de-duplication log. A repeated delivery with the same event id is
-- recognised and short-circuited before it even reaches the upsert.
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id    TEXT PRIMARY KEY,
  source      TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Audit trail: one row per (source, run). Makes the resilience story visible —
-- you can see one source fail while the others succeed in the same run.
CREATE TABLE IF NOT EXISTS sync_runs (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source      TEXT NOT NULL,
  mode        TEXT NOT NULL,            -- 'incremental' | 'full'
  status      TEXT NOT NULL,            -- 'success' | 'failed'
  fetched     INT NOT NULL DEFAULT 0,
  upserted    INT NOT NULL DEFAULT 0,
  unchanged   INT NOT NULL DEFAULT 0,
  fell_back   BOOLEAN NOT NULL DEFAULT false,
  error       TEXT,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sync_runs_source_idx ON sync_runs (source, started_at);
