-- Stage 7: risk profile and the trade log used by the loss limits.
CREATE TABLE IF NOT EXISTS risk_profiles (
  actor       TEXT PRIMARY KEY,
  profile     JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS trades (
  id           BIGSERIAL PRIMARY KEY,
  actor        TEXT NOT NULL,
  api_symbol   TEXT NOT NULL,
  symbol       TEXT NOT NULL,
  market       TEXT NOT NULL CHECK (market IN ('forex', 'deriv')),
  direction    TEXT NOT NULL CHECK (direction IN ('long', 'short')),
  lots         NUMERIC(12, 2) NOT NULL CHECK (lots > 0),
  entry        NUMERIC(24, 10) NOT NULL,
  stop         NUMERIC(24, 10) NOT NULL,
  target       NUMERIC(24, 10),
  exit_price   NUMERIC(24, 10),
  risk_amount  NUMERIC(14, 2) NOT NULL,
  pnl          NUMERIC(14, 2),
  model_id     TEXT,
  notes        TEXT NOT NULL DEFAULT '',
  opened_at    TIMESTAMPTZ NOT NULL,
  closed_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trades_actor_opened ON trades (actor, opened_at DESC);
