import type { Candle, Tick } from "./types";
import { monthStart, nextMonthStart, weekStart } from "./timeframes";

/**
 * Builds candles from ticks for a fixed bucket width (seconds). Buckets are
 * aligned to the epoch (e.g. 60 s buckets start on the minute). A bucket is
 * complete only once `now` has passed its end. Empty buckets are skipped,
 * never filled.
 */
export function ticksToCandles(ticks: Tick[], seconds: number, now: number): Candle[] {
  const out: Candle[] = [];
  let cur: Candle | null = null;
  const sorted = [...ticks].sort((a, b) => a.epoch - b.epoch);
  for (const t of sorted) {
    if (!Number.isFinite(t.quote)) continue;
    const bucket = Math.floor(t.epoch / seconds) * seconds;
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      cur = { time: bucket, open: t.quote, high: t.quote, low: t.quote, close: t.quote, complete: false };
    } else {
      cur.high = Math.max(cur.high, t.quote);
      cur.low = Math.min(cur.low, t.quote);
      cur.close = t.quote;
    }
  }
  if (cur) out.push(cur);
  return out.map((c) => ({ ...c, complete: c.time + seconds <= now }));
}

/** Groups candles into buckets by a key function (bucket start time). */
function groupCandles(candles: Candle[], keyOf: (t: number) => number, endOf: (start: number) => number, now: number): Candle[] {
  const out: Candle[] = [];
  let cur: Candle | null = null;
  let curEnd = 0;
  let allComplete = true;
  for (const c of candles) {
    const key = keyOf(c.time);
    if (!cur || cur.time !== key) {
      if (cur) out.push({ ...cur, complete: allComplete && curEnd <= now });
      cur = { time: key, open: c.open, high: c.high, low: c.low, close: c.close, complete: false };
      curEnd = endOf(key);
      allComplete = c.complete;
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      allComplete = allComplete && c.complete;
    }
  }
  if (cur) out.push({ ...cur, complete: allComplete && curEnd <= now });
  return out;
}

/** Daily → weekly (weeks start Monday 00:00 UTC). */
export function dailyToWeekly(daily: Candle[], now: number): Candle[] {
  return groupCandles(daily, weekStart, (s) => s + 7 * 86400, now);
}

/** Daily → monthly (calendar months, UTC). */
export function dailyToMonthly(daily: Candle[], now: number): Candle[] {
  return groupCandles(daily, monthStart, nextMonthStart, now);
}
