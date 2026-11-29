/**
 * Timeframe → provider granularity. Deriv's documented candle widths stop
 * at one day (86400 s), so Weekly and Monthly are aggregated from daily
 * candles and labelled "aggregated", never "historical".
 */
export const NATIVE_GRANULARITY: Record<string, number> = {
  "1M": 60,
  "2M": 120,
  "3M": 180,
  "5M": 300,
  "10M": 600,
  "15M": 900,
  "30M": 1800,
  "1H": 3600,
  "2H": 7200,
  "4H": 14400,
  "8H": 28800,
  D: 86400,
};

export const AGGREGATED_TIMEFRAMES = ["W", "M"] as const;

export function isNative(tf: string): boolean {
  return tf in NATIVE_GRANULARITY;
}

export function isSupportedTimeframe(tf: string): boolean {
  return isNative(tf) || (AGGREGATED_TIMEFRAMES as readonly string[]).includes(tf);
}

export function granularityOf(tf: string): number {
  const g = NATIVE_GRANULARITY[tf];
  if (!g) throw new Error(`Timeframe ${tf} has no native granularity`);
  return g;
}

/** Nominal seconds per bar, for gap detection and completeness checks. */
export function nominalSeconds(tf: string): number {
  if (isNative(tf)) return granularityOf(tf);
  if (tf === "W") return 7 * 86400;
  if (tf === "M") return 31 * 86400;
  throw new Error(`Unknown timeframe ${tf}`);
}

/** Start of the UTC week (Monday 00:00) containing `epoch`. */
export function weekStart(epoch: number): number {
  const d = new Date(epoch * 1000);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day) / 1000;
}

/** Start of the UTC calendar month containing `epoch`. */
export function monthStart(epoch: number): number {
  const d = new Date(epoch * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
}

export function nextMonthStart(epoch: number): number {
  const d = new Date(epoch * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
}
