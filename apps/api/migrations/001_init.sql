-- Stage 3: instruments, candles, audit log.
-- All timestamps are UTC (timestamptz). Prices are NUMERIC to avoid float drift.

CREATE TABLE IF NOT EXISTS instruments (
  api_symbol     TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  market         TEXT NOT NULL CHECK (market IN ('forex', 'deriv')),
  forex_symbol   TEXT,
  family         TEXT,
  decimals       INTEGER NOT NULL,
  is_open        BOOLEAN NOT NULL,
  is_suspended   BOOLEAN NOT NULL,
  raw_market     TEXT NOT NULL DEFAULT '',
  raw_submarket  TEXT NOT NULL DEFAULT '',
  discovered_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Only completed bars are stored: a forming bar would change later and
-- storing it would let later analysis see a value that was never final.
CREATE TABLE IF NOT EXISTS candles (
  api_symbol   TEXT NOT NULL,
  timeframe    TEXT NOT NULL,
  ts           TIMESTAMPTZ NOT NULL,
  open         NUMERIC(24, 10) NOT NULL,
  high         NUMERIC(24, 10) NOT NULL,
  low          NUMERIC(24, 10) NOT NULL,
  close        NUMERIC(24, 10) NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('historical', 'aggregated')),
  provider     TEXT NOT NULL,
  ingested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (api_symbol, timeframe, ts),
  CHECK (high >= GREATEST(open, close) AND low <= LEAST(open, close))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id      BIGSERIAL PRIMARY KEY,
  ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor   TEXT NOT NULL,
  action  TEXT NOT NULL,
  detail  JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- Use TimescaleDB when the server offers it; plain Postgres otherwise.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'timescaledb') THEN
    CREATE EXTENSION IF NOT EXISTS timescaledb;
    PERFORM create_hypertable('candles', 'ts', if_not_exists => TRUE, migrate_data => TRUE);
  END IF;
END $$;
