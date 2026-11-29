/**
 * Test fixtures: hand-built analyses so each model's checklist can be
 * exercised precisely (valid, invalid, pending) without depending on how
 * random candles happen to fall.
 */
import type { Analysis, Bar, DealingRange, Detection, MultiTimeframe } from "@ict/ict-engine";
import type { ModelInput } from "./types";

export const STEP = 300;

export function det(concept: Detection["concept"], p: Partial<Detection> & { confirmedAt: number }): Detection {
  return {
    id: `${concept}:${p.confirmedAt}:${p.direction ?? "x"}:${p.low ?? 0}`,
    concept,
    direction: null,
    timeframe: "5M",
    formedAt: p.confirmedAt,
    low: 0,
    high: 0,
    states: [{ state: concept === "fvg" ? "open" : concept === "breaker" ? "active" : concept.includes("swing") || concept.startsWith("p") ? "untouched" : "confirmed", at: p.confirmedAt }],
    evidence: { rule: "fixture", params: {}, bars: [] },
    explanation: `${concept} fixture`,
    tags: {},
    ...p,
  };
}

export function flatBars(start: number, n: number, mid = 100.5, half = 0.2): Bar[] {
  return Array.from({ length: n }, (_, i) => ({ time: start + i * STEP, open: mid, high: mid + half, low: mid - half, close: mid }));
}

export function analysis(tf: string, bars: Bar[], detections: Detection[], extra: Partial<Analysis> = {}): Analysis {
  return {
    engineVersion: "test",
    timeframe: tf,
    params: {} as Analysis["params"],
    asOf: bars.at(-1)!.time,
    barCount: bars.length,
    trend: null,
    lastStructure: null,
    dealingRange: null,
    detections: [...detections].sort((a, b) => a.confirmedAt - b.confirmedAt),
    liquidityTargets: { above: null, below: null },
    ...extra,
  };
}

export function mtf(htf: "bullish" | "bearish" | "neutral", opts: { daily?: "bullish" | "bearish" | "neutral"; draw?: Detection | null } = {}): MultiTimeframe {
  const daily = opts.daily ?? htf;
  return {
    views: [{ timeframe: "D", role: "", bias: daily, zone: null, lastStructure: null, reason: `Daily ${daily}` }],
    htfBias: htf,
    intradayBias: htf,
    aligned: htf !== "neutral",
    alignmentScore: htf === "neutral" ? 20 : 100,
    drawOnLiquidity: { target: opts.draw ?? null, timeframe: opts.draw ? "D" : null, reason: opts.draw ? "Draw fixture" : "No draw" },
    steps: [],
  };
}

/** A standard bullish sequence: sell-side sweep → displacement MSS → FVG. */
export function bullishSequence(t: (i: number) => number, opts: { levelConcept?: string; displacement?: boolean } = {}) {
  const sweep = det("liquidity-sweep", { confirmedAt: t(40), direction: "bullish", low: 98.5, high: 99, tags: { levelConcept: opts.levelConcept ?? "swing-low", side: "sell-side" }, evidence: { rule: "f", params: {}, bars: [], measured: { level: 99 } } });
  const mss = det("mss", { confirmedAt: t(45), direction: "bullish", low: 100.4, high: 100.4, tags: { withDisplacement: opts.displacement ?? true } });
  const fvg = det("fvg", { confirmedAt: t(45), formedAt: t(43), direction: "bullish", low: 99.6, high: 100, tags: { ce: 99.8 } });
  return { sweep, mss, fvg };
}

export function pool(price: number, side: "buy-side" | "sell-side", confirmedAt: number, tf = "1H"): Detection {
  return det(side === "buy-side" ? "swing-high" : "swing-low", { confirmedAt, low: price, high: price, timeframe: tf, tags: { side, pool: "swing" } });
}

export function input(p: { bars: Bar[]; dets: Detection[]; ctxDets?: Detection[]; mtf?: MultiTimeframe | null; market?: "forex" | "deriv"; entryExtra?: Partial<Analysis>; dealingRange?: DealingRange | null }): ModelInput {
  const entry = analysis("5M", p.bars, p.dets, p.entryExtra);
  const context = analysis("1H", p.bars, p.ctxDets ?? [], { dealingRange: p.dealingRange ?? null });
  return { market: p.market ?? "forex", entry, entryBars: p.bars, context, mtf: p.mtf === undefined ? mtf("bullish") : p.mtf };
}
