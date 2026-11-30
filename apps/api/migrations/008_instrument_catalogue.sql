-- Deriv Stage A: keep instruments that disappear from active_symbols
-- (marked unlisted, never deleted, so stored history stays explainable)
-- and record when each was first seen.
ALTER TABLE instruments ADD COLUMN IF NOT EXISTS listed BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE instruments ADD COLUMN IF NOT EXISTS first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();
