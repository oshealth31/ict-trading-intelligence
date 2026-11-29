import { isBear, isBull } from "./indicators";
import type { Bar, Detection, EngineParams } from "./types";

/**
 * Order blocks and breakers, derived from confirmed BOS/MSS events.
 *
 * Bullish order block: for a bullish break at bar j, take the leg extreme
 * (lowest low since the broken swing); the order block is the last
 * bearish candle at or up to `obLookback` bars before that extreme.
 * Zone = that candle's low … high; mean threshold = 50% of its body.
 * Confirmed at the break bar (the order block is not known before the
 * break proves it). Bearish order blocks mirror this.
 *
 * States: active → mitigated (price trades back into the zone) →
 * invalidated (a candle closes beyond the far edge). An invalidated order
 * block becomes a breaker in the opposite direction, confirmed on that bar.
 */
export function orderBlockDetections(bars: Bar[], structure: Detection[], tf: string, p: EngineParams): Detection[] {
  const out: Detection[] = [];
  const indexOf = new Map(bars.map((b, i) => [b.time, i]));
  const pending: Array<{ ob: Detection; startIndex: number }> = [];

  for (const s of structure) {
    if (s.concept !== "bos" && s.concept !== "mss") continue;
    const j = indexOf.get(s.confirmedAt);
    const ext = indexOf.get(Number(s.tags.legExtremeTime));
    if (j === undefined || ext === undefined) continue;
    const bullish = s.direction === "bullish";
    let k = -1;
    for (let x = ext; x >= Math.max(0, ext - p.obLookback); x--) {
      if (bullish ? isBear(bars[x]!) : isBull(bars[x]!)) {
        k = x;
        break;
      }
    }
    if (k < 0) continue;
    const c = bars[k]!;
    const ob: Detection = {
      id: `order-block:${tf}:${c.time}:${s.direction}`,
      concept: "order-block",
      direction: s.direction,
      timeframe: tf,
      formedAt: c.time,
      confirmedAt: s.confirmedAt,
      low: c.low,
      high: c.high,
      states: [{ state: "active", at: s.confirmedAt }],
      evidence: {
        rule: `Last ${bullish ? "down" : "up"}-close candle at or before the leg ${bullish ? "low" : "high"}, proven by a ${s.concept.toUpperCase()}`,
        params: { lookback: p.obLookback },
        bars: [c.time, bars[ext]!.time, s.confirmedAt],
        measured: { meanThreshold: (c.open + c.close) / 2 },
      },
      explanation: `${bullish ? "Bullish" : "Bearish"} order block ${c.low}–${c.high} (mean threshold ${(c.open + c.close) / 2}), confirmed by the ${s.concept.toUpperCase()} at ${s.low}.`,
      tags: { meanThreshold: (c.open + c.close) / 2, provenBy: s.id },
    };
    // Same candle can be proven by more than one break; keep the first.
    if (out.some((o) => o.id === ob.id)) continue;
    out.push(ob);
    pending.push({ ob, startIndex: j + 1 });
  }

  // Walk forward from each block's confirmation and stamp state changes.
  for (const { ob, startIndex } of pending) {
    const bullish = ob.direction === "bullish";
    for (let x = startIndex; x < bars.length; x++) {
      const b = bars[x]!;
      const last = ob.states.at(-1)!.state;
      if (last === "active" && (bullish ? b.low <= ob.high : b.high >= ob.low)) ob.states.push({ state: "mitigated", at: b.time });
      if (bullish ? b.close < ob.low : b.close > ob.high) {
        ob.states.push({ state: "invalidated", at: b.time, note: "Closed through: now a breaker" });
        out.push({
          id: `breaker:${tf}:${b.time}:${bullish ? "bearish" : "bullish"}`,
          concept: "breaker",
          direction: bullish ? "bearish" : "bullish",
          timeframe: tf,
          formedAt: ob.formedAt,
          confirmedAt: b.time,
          low: ob.low,
          high: ob.high,
          states: [{ state: "active", at: b.time }],
          evidence: {
            rule: `${bullish ? "Bullish" : "Bearish"} order block closed through; its zone now acts in the opposite direction`,
            params: {},
            bars: [ob.formedAt, b.time],
            measured: { close: b.close },
          },
          explanation: `${bullish ? "Bearish" : "Bullish"} breaker ${ob.low}–${ob.high}: the former ${ob.direction} order block failed.`,
          tags: { fromOrderBlock: ob.id },
        });
        break;
      }
    }
  }
  return out.sort((a, b) => a.confirmedAt - b.confirmedAt || a.id.localeCompare(b.id));
}
