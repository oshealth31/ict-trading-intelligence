-- Replay: the exact 5-minute bars a backtest used, and the user's chart drawings for that run.
ALTER TABLE backtest_runs ADD COLUMN IF NOT EXISTS bars JSONB;
ALTER TABLE backtest_runs ADD COLUMN IF NOT EXISTS decimals SMALLINT;
ALTER TABLE backtest_runs ADD COLUMN IF NOT EXISTS drawings JSONB NOT NULL DEFAULT '[]'::jsonb;
