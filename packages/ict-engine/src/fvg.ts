import { isDisplacement } from "./structure";
import type { Bar, Detection, Direction, EngineParams } from "./types";

/**
 * Fair Value Gaps.
 *
 * Bullish FVG at bar i: low[i] > high[i-2]; zone = high[i-2] … low[i].
 * Bearish FVG at bar i: high[i] < low[i-2]; zone = high[i] … low[i-2].
 * Size must be ≥ fvgMinAtr × ATR(i). Confirmed at the close of bar i.
 * CE (consequent encroachment) = 50% of the zone.
 *
 * States, each stamped with the bar that caused it:
 *   open → tapped (price enters) → ce (reaches 50%) → filled (crosses the
 *   far edge); "inverted" when a body closes fully through the far edge.
 *   An inverted FVG is an Inverse FVG (IFVG) acting in the opposite
 *   direction; it is no longer tracked after that.
 *
 * BPR: when a new FVG overlaps an earlier opposite FVG that is not yet
 * inverted, the overlap is a Balanced Price Range.
 */
export function fvgDetections(bars: Bar[], atr: Array<number | undefined>, tf: string, p: EngineParams): Detection[] {
  const out: Detection[] = [];
  const active: Detection[] = [];

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;

    // 1) Update FVGs confirmed on earlier bars with this bar's price action.
    for (let k = active.length - 1; k >= 0; k--) {
      const f = active[k]!;
      const ce = (f.low + f.high) / 2;
      const last = f.states.at(-1)!.state;
      const push = (state: string, note?: string) => f.states.push(note ? { state, at: b.time, note } : { state, at: b.time });
      if (f.direction === "bullish") {
        if (last === "open" && b.low <= f.high) push("tapped");
        if (["open", "tapped"].includes(f.states.at(-1)!.state) && b.low <= ce) push("ce");
        if (["open", "tapped", "ce"].includes(f.states.at(-1)!.state) && b.low <= f.low) push("filled");
        if (b.close < f.low) {
          push("inverted", "Body closed below the gap: now a bearish inverse FVG");
          active.splice(k, 1);
        }
      } else {
        if (last === "open" && b.high >= f.low) push("tapped");
        if (["open", "tapped"].includes(f.states.at(-1)!.state) && b.high >= ce) push("ce");
        if (["open", "tapped", "ce"].includes(f.states.at(-1)!.state) && b.high >= f.high) push("filled");
        if (b.close > f.high) {
          push("inverted", "Body closed above the gap: now a bullish inverse FVG");
          active.splice(k, 1);
        }
      }
    }

    // 2) Detect a new FVG completed by this bar.
    if (i < 2) continue;
    const a = atr[i];
    if (a === undefined) continue;
    const first = bars[i - 2]!;
    const mid = bars[i - 1]!;
    let dir: Direction | null = null;
    let low = 0;
    let high = 0;
    if (b.low > first.high) {
      dir = "bullish";
      low = first.high;
      high = b.low;
    } else if (b.high < first.low) {
      dir = "bearish";
      low = b.high;
      high = first.low;
    }
    if (!dir) continue;
    const size = high - low;
    if (size < p.fvgMinAtr * a || size < p.minZoneSize) continue;

    const det: Detection = {
      id: `fvg:${tf}:${b.time}:${dir}`,
      concept: "fvg",
      direction: dir,
      timeframe: tf,
      formedAt: first.time,
      confirmedAt: b.time,
      low,
      high,
      states: [{ state: "open", at: b.time }],
      evidence: {
        rule: dir === "bullish" ? "Low of candle 3 above high of candle 1" : "High of candle 3 below low of candle 1",
        params: { minSizeAtr: p.fvgMinAtr, atrPeriod: p.atrPeriod },
        bars: [first.time, mid.time, b.time],
        measured: { size, atr: a, ce: (low + high) / 2 },
      },
      explanation: `${dir === "bullish" ? "Bullish" : "Bearish"} FVG ${low}–${high} (${(size / a).toFixed(2)}× ATR), CE ${(low + high) / 2}.`,
      tags: { ce: (low + high) / 2, displacementCandle: isDisplacement(mid, atr[i - 1], p) },
    };

    // BPR against earlier, still-active opposite gaps.
    for (const o of active) {
      if (o.direction === dir) continue;
      const lo = Math.max(o.low, low);
      const hi = Math.min(o.high, high);
      if (hi <= lo) continue;
      out.push({
        id: `bpr:${tf}:${b.time}:${o.confirmedAt}`,
        concept: "bpr",
        direction: dir,
        timeframe: tf,
        formedAt: o.formedAt,
        confirmedAt: b.time,
        low: lo,
        high: hi,
        states: [{ state: "open", at: b.time }],
        evidence: {
          rule: "Overlap of a bullish and a bearish FVG",
          params: {},
          bars: [...o.evidence.bars, first.time, mid.time, b.time],
          measured: { overlap: hi - lo },
        },
        explanation: `Balanced price range ${lo}–${hi}: overlap of ${o.direction} FVG (${o.low}–${o.high}) and ${dir} FVG (${low}–${high}).`,
        tags: { olderFvg: o.id, newerFvg: det.id },
      });
    }

    out.push(det);
    active.push(det);
  }
  return out.sort((x, y) => x.confirmedAt - y.confirmedAt || x.id.localeCompare(y.id));
}
