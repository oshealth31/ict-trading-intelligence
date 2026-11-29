import type { Swing } from "./swings";
import type { Bar, Detection, EngineParams } from "./types";

/**
 * Liquidity on the chart.
 *
 * Pools: every confirmed swing high (buy-side) and swing low (sell-side),
 * equal highs / lows, and key levels (previous day/week, Asian range).
 * On Deriv synthetics these are chart levels only, not verified orders.
 *
 * Equal highs: a newly confirmed swing high within `equalTolAtr` × ATR of
 * an earlier swing high that price has not yet traded through. Mirror for
 * equal lows.
 *
 * For each level, once known, the next bars decide:
 *   swept  – a wick trades beyond the level and a candle closes back on
 *            the original side within `sweepCloseBackBars` extra bars;
 *   taken  – price closes beyond the level and stays (a run, not a sweep).
 * A sweep is recorded as its own detection. It is NOT a reversal signal by
 * itself; models require structure confirmation afterwards.
 */
export function liquidityDetections(
  bars: Bar[],
  swings: Swing[],
  atr: Array<number | undefined>,
  keyLevels: Detection[],
  tf: string,
  p: EngineParams,
): Detection[] {
  const out: Detection[] = [];
  const byConfirm = new Map<number, Swing[]>();
  for (const s of swings) byConfirm.set(s.confirmIndex, [...(byConfirm.get(s.confirmIndex) ?? []), s]);

  type Level = { det: Detection; side: "buy" | "sell"; price: number; pendingSince: number | null; pendingBars: number };
  const levels: Level[] = [];
  const keyQueue = [...keyLevels].sort((a, b) => a.confirmedAt - b.confirmedAt);
  let kq = 0;

  const swingLevel = (s: Swing, bars: Bar[], j: number): Detection => ({
    id: `pool:${tf}:${s.time}:${s.kind}`,
    concept: s.kind === "high" ? "swing-high" : "swing-low",
    direction: null,
    timeframe: tf,
    formedAt: s.time,
    confirmedAt: bars[j]!.time,
    low: s.price,
    high: s.price,
    states: [{ state: "untouched", at: bars[j]!.time }],
    evidence: { rule: "Confirmed swing point", params: { swingStrength: p.swingStrength }, bars: [s.time] },
    explanation: `${s.kind === "high" ? "Buy-side" : "Sell-side"} liquidity at swing ${s.kind} ${s.price}.`,
    tags: { side: s.kind === "high" ? "buy-side" : "sell-side", pool: "swing" },
  });

  for (let j = 0; j < bars.length; j++) {
    const b = bars[j]!;

    // 1) Key levels known at this bar's open (their period ended before it).
    while (kq < keyQueue.length && keyQueue[kq]!.confirmedAt <= b.time) {
      const k = keyQueue[kq++]!;
      levels.push({ det: k, side: k.tags.side === "buy-side" ? "buy" : "sell", price: k.low, pendingSince: null, pendingBars: 0 });
    }

    // 2) Resolve known levels against this bar.
    for (let x = levels.length - 1; x >= 0; x--) {
      const L = levels[x]!;
      const beyond = L.side === "buy" ? b.high > L.price : b.low < L.price;
      const closedBeyond = L.side === "buy" ? b.close > L.price : b.close < L.price;
      const remove = () => levels.splice(x, 1);

      if (L.pendingSince !== null) {
        if (!closedBeyond) {
          sweep(L, b, j, "closed back inside after a close beyond");
          remove();
        } else if (++L.pendingBars >= p.sweepCloseBackBars) {
          L.det.states.push({ state: "taken", at: b.time, note: "Price stayed beyond the level" });
          remove();
        }
        continue;
      }
      if (!beyond) continue;
      if (!closedBeyond) {
        sweep(L, b, j, "wick beyond, close back inside");
        remove();
      } else if (p.sweepCloseBackBars > 0) {
        L.pendingSince = b.time;
        L.pendingBars = 0;
      } else {
        L.det.states.push({ state: "taken", at: b.time });
        remove();
      }
    }

    // 3) Swings confirmed by this bar's close: add as pools, check equal levels.
    for (const s of byConfirm.get(j) ?? []) {
      const side = s.kind === "high" ? "buy" : "sell";
      const a = atr[j];
      if (a !== undefined) {
        const tol = p.equalTolAtr * a;
        // Compare with recent swing pools that have not been taken (a pool
        // swept by a wick within tolerance still counts as "equal").
        const match = out
          .filter((d) => d.tags.pool === "swing" && d.tags.side === (side === "buy" ? "buy-side" : "sell-side"))
          .slice(-p.maxTrackedLevels)
          .reverse()
          .map((d) => ({ det: d, price: d.low }))
          .find((m) => !["taken", "untracked"].includes(m.det.states.at(-1)!.state) && Math.abs(m.price - s.price) <= tol);
        if (match) {
          const lvl = side === "buy" ? Math.max(match.price, s.price) : Math.min(match.price, s.price);
          const eq: Detection = {
            id: `${side === "buy" ? "equal-highs" : "equal-lows"}:${tf}:${b.time}`,
            concept: side === "buy" ? "equal-highs" : "equal-lows",
            direction: null,
            timeframe: tf,
            formedAt: match.det.formedAt,
            confirmedAt: b.time,
            low: Math.min(match.price, s.price),
            high: Math.max(match.price, s.price),
            states: [{ state: "untouched", at: b.time }],
            evidence: {
              rule: `Two swing ${s.kind}s within ${p.equalTolAtr} × ATR`,
              params: { tolAtr: p.equalTolAtr },
              bars: [match.det.formedAt, s.time],
              measured: { difference: Math.abs(match.price - s.price), tolerance: tol },
            },
            explanation: `Equal ${s.kind}s near ${lvl}: resting ${side === "buy" ? "buy" : "sell"}-side liquidity on the chart.`,
            tags: { side: side === "buy" ? "buy-side" : "sell-side", pool: "equal" },
          };
          out.push(eq);
          levels.push({ det: eq, side, price: lvl, pendingSince: null, pendingBars: 0 });
        }
      }
      const det = swingLevel(s, bars, j);
      out.push(det);
      levels.push({ det, side, price: s.price, pendingSince: null, pendingBars: 0 });
      // Cap tracked swing pools per side.
      const swingPools = levels.filter((L) => L.side === side && L.det.tags.pool === "swing");
      if (swingPools.length > p.maxTrackedLevels) {
        const oldest = swingPools[0]!;
        oldest.det.states.push({ state: "untracked", at: b.time, note: "Older than the tracking limit" });
        levels.splice(levels.indexOf(oldest), 1);
      }
    }
  }

  function sweep(L: Level, b: Bar, j: number, how: string) {
    L.det.states.push({ state: "swept", at: b.time, note: how });
    const extreme = L.side === "buy" ? Math.max(b.high, ...(L.pendingSince ? [bars[j - 1]!.high] : [])) : Math.min(b.low, ...(L.pendingSince ? [bars[j - 1]!.low] : []));
    out.push({
      id: `liquidity-sweep:${tf}:${b.time}:${L.det.id}`,
      concept: "liquidity-sweep",
      direction: L.side === "buy" ? "bearish" : "bullish",
      timeframe: tf,
      formedAt: L.pendingSince ?? b.time,
      confirmedAt: b.time,
      low: Math.min(L.price, extreme),
      high: Math.max(L.price, extreme),
      states: [{ state: "confirmed", at: b.time }],
      evidence: {
        rule: `Traded beyond ${L.side}-side level then closed back inside (${how})`,
        params: { closeBackBars: p.sweepCloseBackBars },
        bars: L.pendingSince ? [L.pendingSince, b.time] : [b.time],
        measured: { level: L.price, extreme, close: b.close },
      },
      explanation: `${L.side === "buy" ? "Buy" : "Sell"}-side liquidity swept at ${L.price} (${L.det.concept}). A sweep alone is not a confirmed reversal.`,
      tags: { level: L.det.id, levelConcept: L.det.concept, side: L.side === "buy" ? "buy-side" : "sell-side" },
    });
  }

  return out.sort((a, b) => a.confirmedAt - b.confirmedAt || a.id.localeCompare(b.id));
}
