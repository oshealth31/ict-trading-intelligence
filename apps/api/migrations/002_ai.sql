-- Stage 6: AI analyst exchanges, kept for audit.
CREATE TABLE IF NOT EXISTS ai_messages (
  id          BIGSERIAL PRIMARY KEY,
  ts          TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor       TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('ask', 'screenshot')),
  symbol      TEXT,
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  source      TEXT NOT NULL,
  model       TEXT,
  no_trade    BOOLEAN,
  warnings    JSONB NOT NULL DEFAULT '[]'::jsonb,
  cited_facts JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS ai_messages_actor_ts ON ai_messages (actor, ts DESC);
