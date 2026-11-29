import type { Bar, Detection } from "./types";

export interface Swing {
  index: number;
  time: number;
  price: number;
  kind: "high" | "low";
  /** Index of the bar whose close confirms the swing (index + strength). */
  confirmIndex: number;
}

/**
 * Fractal swings. A swing high at i has a high strictly above the `n` bars
 * before it and at least as high as the `n` bars after it (so a flat top
 * counts once, at its first bar). It is only known once bar i+n has closed.
 */
export function findSwings(bars: Bar[], n: number): Swing[] {
  const out: Swing[] = [];
  for (let j = 2 * n; j < bars.length; j++) {
    const i = j - n;
    const c = bars[i]!;
    let isHigh = true;
    let isLow = true;
    for (let k = i - n; k <= i + n; k++) {
      if (k === i) continue;
      const o = bars[k]!;
      // Strictly beyond the left side; at least equal to the right side, so
      // a flat top or bottom gives one swing at its first bar.
      if (k < i ? o.high >= c.high : o.high > c.high) isHigh = false;
      if (k < i ? o.low <= c.low : o.low < c.low) isLow = false;
    }
    if (isHigh) out.push({ index: i, time: c.time, price: c.high, kind: "high", confirmIndex: j });
    if (isLow) out.push({ index: i, time: c.time, price: c.low, kind: "low", confirmIndex: j });
  }
  return out;
}

export function swingDetections(bars: Bar[], swings: Swing[], timeframe: string, n: number): Detection[] {
  return swings.map((s) => ({
    id: `swing-${s.kind}:${timeframe}:${s.time}`,
    concept: s.kind === "high" ? "swing-high" : "swing-low",
    direction: null,
    timeframe,
    formedAt: bars[s.index - n]!.time,
    confirmedAt: bars[s.confirmIndex]!.time,
    low: s.price,
    high: s.price,
    states: [{ state: "confirmed", at: bars[s.confirmIndex]!.time }],
    evidence: {
      rule: `${s.kind === "high" ? "High" : "Low"} beyond the ${n} bars before it and not exceeded by the ${n} bars after it`,
      params: { swingStrength: n },
      bars: bars.slice(s.index - n, s.index + n + 1).map((b) => b.time),
    },
    explanation: `Swing ${s.kind} at ${s.price}, known only after ${n} more bars closed.`,
    tags: {},
  }));
}
