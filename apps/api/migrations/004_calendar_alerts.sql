-- Stage 8: economic calendar, settings and in-app notifications.
CREATE TABLE IF NOT EXISTS user_settings (
  actor       TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (actor, key)
);

-- Last good copy of each official calendar file, so a restart or an outage
-- falls back to what was actually published rather than to nothing.
CREATE TABLE IF NOT EXISTS source_cache (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manual_events (
  id          BIGSERIAL PRIMARY KEY,
  actor       TEXT NOT NULL,
  title       TEXT NOT NULL,
  currency    TEXT NOT NULL,
  impact      TEXT NOT NULL CHECK (impact IN ('high', 'medium', 'low')),
  event_time  TIMESTAMPTZ NOT NULL,
  previous    TEXT,
  forecast    TEXT,
  actual      TEXT,
  source_url  TEXT,
  note        TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS manual_events_actor_time ON manual_events (actor, event_time);

CREATE TABLE IF NOT EXISTS notifications (
  id          BIGSERIAL PRIMARY KEY,
  actor       TEXT NOT NULL,
  dedupe_key  TEXT NOT NULL,
  kind        TEXT NOT NULL,
  severity    TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'important')),
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  symbol      TEXT,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at     TIMESTAMPTZ,
  UNIQUE (actor, dedupe_key)
);
CREATE INDEX IF NOT EXISTS notifications_actor_created ON notifications (actor, created_at DESC);
