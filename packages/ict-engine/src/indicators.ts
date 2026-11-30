import type { Bar } from "./types";

/**
 * Wilder's ATR. Value at index i uses bars 0..i only. Undefined until
 * `period` true ranges exist (index period-1 uses the first bar's range).
 */
export function atrSeries(bars: Bar[], period: number): Array<number | undefined> {
  const out: Array<number | undefined> = new Array(bars.length).fill(undefined);
  let sum = 0;
  let atr: number | undefined;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    const prevClose = i > 0 ? bars[i - 1]!.close : b.close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose));
    if (i < period) {
      sum += tr;
      if (i === period - 1) atr = sum / period;
    } else {
      atr = (atr! * (period - 1) + tr) / period;
    }
    out[i] = atr;
  }
  return out;
}

/**
 * Median true range of the last `window` bars (bar i included), so a
 * single spike barely moves it. Undefined until `window` bars exist.
 */
export function medianRangeSeries(bars: Bar[], window: number): Array<number | undefined> {
  const out: Array<number | undefined> = new Array(bars.length).fill(undefined);
  const trs: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    const prevClose = i > 0 ? bars[i - 1]!.close : b.close;
    trs.push(Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose)));
    if (i + 1 >= window) {
      const w = trs.slice(i + 1 - window, i + 1).sort((x, y) => x - y);
      out[i] = w[w.length >> 1];
    }
  }
  return out;
}

/**
 * Times of bars whose range is at least `multiple` × the median range of
 * the `lookback` bars before them (judged on earlier bars only).
 */
export function suddenMoveTimes(bars: Bar[], multiple: number, lookback = 100, minHistory = 20): Set<number> {
  const out = new Set<number>();
  if (!(multiple > 0)) return out;
  for (let i = minHistory; i < bars.length; i++) {
    const w = bars.slice(Math.max(0, i - lookback), i).map((b) => b.high - b.low).sort((x, y) => x - y);
    const median = w[w.length >> 1]!;
    if (median > 0 && bars[i]!.high - bars[i]!.low >= multiple * median) out.add(bars[i]!.time);
  }
  return out;
}

export const body = (b: Bar) => Math.abs(b.close - b.open);
export const range = (b: Bar) => b.high - b.low;
export const isBull = (b: Bar) => b.close > b.open;
export const isBear = (b: Bar) => b.close < b.open;
