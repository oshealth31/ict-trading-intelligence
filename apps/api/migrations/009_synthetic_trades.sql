-- Deriv Stage F: synthetic-index trades record their multiplier contract
-- (type, multiplier, commission, worst case). For these trades `lots` holds
-- the stake. NULL for Forex trades.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS contract JSONB;
