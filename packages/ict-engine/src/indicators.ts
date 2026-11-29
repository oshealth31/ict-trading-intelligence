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

export const body = (b: Bar) => Math.abs(b.close - b.open);
export const range = (b: Bar) => b.high - b.low;
export const isBull = (b: Bar) => b.close > b.open;
export const isBear = (b: Bar) => b.close < b.open;
