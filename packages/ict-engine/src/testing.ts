import type { Bar } from "./types";

/** Builds bars from [open, high, low, close] tuples at a fixed interval. */
export function barsFrom(rows: Array<[number, number, number, number]>, start = 1_800_000_000, step = 3600): Bar[] {
  return rows.map(([open, high, low, close], i) => ({ time: start + i * step, open, high, low, close }));
}

/** Deterministic random walk with drifting regimes, for property tests. */
export function randomBars(seed: number, count: number, step = 900, start = 1_790_000_000): Bar[] {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: Bar[] = [];
  let price = 100;
  let drift = 0;
  for (let i = 0; i < count; i++) {
    if (i % 30 === 0) drift = (rnd() - 0.5) * 0.4;
    const open = price;
    const close = open + drift + (rnd() - 0.5) * (rnd() < 0.08 ? 4 : 1.2);
    const high = Math.max(open, close) + rnd() * 0.6;
    const low = Math.min(open, close) - rnd() * 0.6;
    const r = (v: number) => Math.round(v * 10000) / 10000;
    out.push({ time: start + i * step, open: r(open), high: r(high), low: r(low), close: r(close) });
    price = close;
  }
  return out;
}
