-- Stage 9: backtest runs, per-instrument model validation, trading journal.
CREATE TABLE IF NOT EXISTS backtest_runs (
  id           BIGSERIAL PRIMARY KEY,
  actor        TEXT NOT NULL,
  api_symbol   TEXT NOT NULL,
  market       TEXT NOT NULL CHECK (market IN ('forex', 'deriv')),
  params       JSONB NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('queued', 'loading', 'running', 'done', 'failed')),
  progress     REAL NOT NULL DEFAULT 0,
  error        TEXT,
  period_from  TIMESTAMPTZ,
  period_to    TIMESTAMPTZ,
  report       JSONB,
  trades       JSONB,
  notes        JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS backtest_runs_actor_created ON backtest_runs (actor, created_at DESC);

-- Latest backtest verdict per instrument and model. "validated" here is what
-- turns "Setup confirmed ≠ strategy validated" into "validated on this instrument".
CREATE TABLE IF NOT EXISTS model_validations (
  actor        TEXT NOT NULL,
  api_symbol   TEXT NOT NULL,
  model_id     TEXT NOT NULL,
  verdict      TEXT NOT NULL CHECK (verdict IN ('validated', 'inconclusive', 'negative', 'insufficient')),
  detail       JSONB NOT NULL,
  run_id       BIGINT REFERENCES backtest_runs (id) ON DELETE CASCADE,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (actor, api_symbol, model_id)
);

ALTER TABLE trades ADD COLUMN IF NOT EXISTS plan_followed  BOOLEAN;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS emotion_before TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS emotion_after  TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS mistakes       JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS lessons        TEXT NOT NULL DEFAULT '';
ALTER TABLE trades ADD COLUMN IF NOT EXISTS rating         SMALLINT CHECK (rating BETWEEN 1 AND 5);
ALTER TABLE trades ADD COLUMN IF NOT EXISTS tags           JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS trade_screenshots (
  id          BIGSERIAL PRIMARY KEY,
  actor       TEXT NOT NULL,
  trade_id    BIGINT NOT NULL REFERENCES trades (id) ON DELETE CASCADE,
  media_type  TEXT NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp')),
  data        BYTEA NOT NULL,
  bytes       INTEGER NOT NULL,
  caption     TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trade_screenshots_trade ON trade_screenshots (trade_id);
