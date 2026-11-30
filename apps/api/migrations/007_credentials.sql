-- Password changed in the app overrides ADMIN_PASSWORD_HASH. session_version
-- is embedded in session tokens; bumping it signs out every other session.
CREATE TABLE IF NOT EXISTS credentials (
  email            TEXT PRIMARY KEY,
  password_hash    TEXT NOT NULL,
  session_version  INTEGER NOT NULL DEFAULT 1,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
