import { atrSeries, medianRangeSeries, type Analysis, type Bar, type Detection } from "@ict/ict-engine";

/**
 * Concept validation against history (Deriv Stage D).
 *
 * For one instrument and timeframe, each ICT concept is checked the same
 * way: what happened after it was confirmed, compared with what happened
 * after random placements of the same geometry (same side, same distance
 * and size measured in volatility units) at random bars of the same
 * history. A concept only "behaves differently from random" when the 95%
 * interval of the difference excludes zero, there are enough events, and
 * the most recent 30% of history points the same way.
 *
 * Outcomes are read only from bars after the confirmation bar, so nothing
 * here uses information the engine did not have when the pattern formed.
 * Results apply to the instrument and timeframe tested, never to others.
 */

export type ConceptKey = "fvg-fill" | "swing-taken" | "bos-follow-through" | "ob-reaction" | "sweep-reversal";

export type ConceptVerdict = "better-than-random" | "worse-than-random" | "no-difference" | "insufficient-data";

export interface ConceptResult {
  key: ConceptKey;
  label: string;
  /** The question being tested, in plain words. */
  question: string;
  horizonBars: number;
  events: number;
  hits: number;
  rate: number | null;
  baselineEvents: number;
  baselineHits: number;
  baselineRate: number | null;
  /** rate − baselineRate, with a 95% interval. */
  diff: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  /** Same difference on the most recent 30% of history. */
  holdoutDiff: number | null;
  holdoutEvents: number;
  verdict: ConceptVerdict;
  summary: string;
}

export interface ConceptValidation {
  bars: number;
  from: number | null;
  to: number | null;
  baselinePerEvent: number;
  minEvents: number;
  results: ConceptResult[];
}

export interface ConceptValidationOptions {
  /** Random placements per event (default 5). */
  baselinePerEvent?: number;
  /** Events needed for a verdict (default 30). */
  minEvents?: number;
  /** Seed for the random placements (default 1); same seed → same result. */
  seed?: number;
}

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Trial {
  /** Index of the bar the event (or placement) is anchored on. */
  i: number;
  hit: boolean | null; // null: not an event (e.g. zone never touched)
}

/** First of two price levels reached after bar i, within h bars. Same bar → stop (conservative). */
function firstTouch(bars: Bar[], i: number, up: number, down: number, h: number): "up" | "down" | null {
  for (let k = i + 1; k <= Math.min(bars.length - 1, i + h); k++) {
    const b = bars[k]!;
    const hitUp = b.high >= up;
    const hitDown = b.low <= down;
    if (hitUp && hitDown) return "down";
    if (hitUp) return "up";
    if (hitDown) return "down";
  }
  return null;
}

function reaches(bars: Bar[], i: number, level: number, side: "above" | "below", h: number): boolean {
  for (let k = i + 1; k <= Math.min(bars.length - 1, i + h); k++) {
    if (side === "above" ? bars[k]!.high >= level : bars[k]!.low <= level) return true;
  }
  return false;
}

interface ConceptSpec {
  key: ConceptKey;
  label: string;
  question: string;
  horizon: number;
  pick: (d: Detection) => boolean;
  /** Outcome for a real detection anchored at bar i. */
  event: (d: Detection, i: number) => boolean | null;
  /** Outcome for the same geometry placed at bar j. */
  baseline: (d: Detection, i: number, j: number) => boolean | null;
}

function twoProp(h1: number, n1: number, h0: number, n0: number) {
  if (!n1 || !n0) return { diff: null, lo: null, hi: null };
  const p1 = h1 / n1;
  const p0 = h0 / n0;
  const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p0 * (1 - p0)) / n0);
  const diff = p1 - p0;
  return { diff, lo: diff - 1.96 * se, hi: diff + 1.96 * se };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function validateConcepts(bars: Bar[], analysis: Analysis, opts: ConceptValidationOptions = {}): ConceptValidation {
  const per = opts.baselinePerEvent ?? 5;
  const minEvents = opts.minEvents ?? 30;
  const rand = rng(opts.seed ?? 1);
  const p = analysis.params;
  const atr = p.atrMethod === "median" ? medianRangeSeries(bars, Math.max(30, p.atrPeriod * 3)) : atrSeries(bars, p.atrPeriod);
  const index = new Map(bars.map((b, i) => [b.time, i]));
  const warm = Math.max(30, p.atrPeriod * 3);
  const usable = (d: Detection) => !d.tags.spikeDriven && index.has(d.confirmedAt);

  /** Distance and size in volatility units at bar i, rebuilt at bar j. */
  const scale = (i: number, j: number) => (atr[j] ?? 0) / (atr[i] ?? 1);

  const specs: ConceptSpec[] = [
    {
      key: "fvg-fill",
      label: "Fair value gaps",
      question: "Does price come back to the gap's midpoint within 20 bars more often than to a random level the same distance away?",
      horizon: 20,
      pick: (d) => d.concept === "fvg",
      event: (d, i) => {
        const ce = (d.low + d.high) / 2;
        return reaches(bars, i, ce, d.direction === "bullish" ? "below" : "above", 20);
      },
      baseline: (d, i, j) => {
        const ce = (d.low + d.high) / 2;
        const level = bars[j]!.close + (ce - bars[i]!.close) * scale(i, j);
        return reaches(bars, j, level, d.direction === "bullish" ? "below" : "above", 20);
      },
    },
    {
      key: "swing-taken",
      label: "Swing highs and lows (chart liquidity)",
      question: "Is a swing level traded through within 50 bars more often than a random level the same distance away?",
      horizon: 50,
      pick: (d) => d.concept === "swing-high" || d.concept === "swing-low",
      event: (d, i) => (d.concept === "swing-high" ? reaches(bars, i, d.high, "above", 50) : reaches(bars, i, d.low, "below", 50)),
      baseline: (d, i, j) => {
        const lvl = d.concept === "swing-high" ? d.high : d.low;
        const level = bars[j]!.close + (lvl - bars[i]!.close) * scale(i, j);
        return reaches(bars, j, level, d.concept === "swing-high" ? "above" : "below", 50);
      },
    },
    {
      key: "bos-follow-through",
      label: "Breaks of structure",
      question: "After a break, does price move 1× volatility in the break's direction before 1× against, more often than after a random bar?",
      horizon: 30,
      pick: (d) => d.concept === "bos" || d.concept === "mss",
      event: (d, i) => {
        const a = atr[i];
        if (!a) return null;
        const c = bars[i]!.close;
        const t = firstTouch(bars, i, c + a, c - a, 30);
        return d.direction === "bullish" ? t === "up" : t === "down";
      },
      baseline: (d, _i, j) => {
        const a = atr[j];
        if (!a) return null;
        const c = bars[j]!.close;
        const t = firstTouch(bars, j, c + a, c - a, 30);
        return d.direction === "bullish" ? t === "up" : t === "down";
      },
    },
    {
      key: "ob-reaction",
      label: "Order blocks",
      question: "When price returns to the block, does it move 1× volatility away before closing through it, more often than at a random zone of the same size?",
      horizon: 50,
      pick: (d) => d.concept === "order-block",
      event: (d, i) => zoneReaction(i, d.low, d.high, d.direction === "bullish", atr[i]),
      baseline: (d, i, j) => {
        const s = scale(i, j);
        const c0 = bars[i]!.close;
        const c1 = bars[j]!.close;
        return zoneReaction(j, c1 + (d.low - c0) * s, c1 + (d.high - c0) * s, d.direction === "bullish", atr[j]);
      },
    },
    {
      key: "sweep-reversal",
      label: "Liquidity sweeps",
      question: "After a sweep, does price reverse 1× volatility before continuing 1×, more often than after a random bar? (A sweep alone is not a confirmed reversal.)",
      horizon: 30,
      pick: (d) => d.concept === "liquidity-sweep",
      event: (d, i) => {
        const a = atr[i];
        if (!a) return null;
        const c = bars[i]!.close;
        const t = firstTouch(bars, i, c + a, c - a, 30);
        return d.direction === "bullish" ? t === "up" : t === "down";
      },
      baseline: (d, _i, j) => {
        const a = atr[j];
        if (!a) return null;
        const c = bars[j]!.close;
        const t = firstTouch(bars, j, c + a, c - a, 30);
        return d.direction === "bullish" ? t === "up" : t === "down";
      },
    },
  ];

  /** Price returns into the zone within 50 bars; then 1× volatility away before a close through it (within 30). */
  function zoneReaction(i: number, low: number, high: number, bullish: boolean, a: number | undefined): boolean | null {
    if (!a || !(high > low)) return null;
    for (let k = i + 1; k <= Math.min(bars.length - 1, i + 50); k++) {
      const b = bars[k]!;
      const touched = bullish ? b.low <= high : b.high >= low;
      if (!touched) continue;
      if (bullish ? b.close < low : b.close > high) return false;
      for (let m = k + 1; m <= Math.min(bars.length - 1, k + 30); m++) {
        const c = bars[m]!;
        if (bullish ? c.high >= high + a : c.low <= low - a) return true;
        if (bullish ? c.close < low : c.close > high) return false;
      }
      return false;
    }
    return null; // never returned to the zone: not an event
  }

  const split = Math.floor(bars.length * 0.7);
  const results: ConceptResult[] = specs.map((spec) => {
    const real: Trial[] = [];
    const base: Trial[] = [];
    for (const d of analysis.detections) {
      if (!spec.pick(d) || !usable(d)) continue;
      const i = index.get(d.confirmedAt)!;
      if (i < warm || i + spec.horizon >= bars.length) continue; // outcome window must be complete
      real.push({ i, hit: spec.event(d, i) });
      for (let r = 0; r < per; r++) {
        const j = warm + Math.floor(rand() * (bars.length - spec.horizon - 1 - warm));
        base.push({ i: j, hit: spec.baseline(d, i, j) });
      }
    }
    const count = (t: Trial[], from = 0, to = Infinity) => {
      const ev = t.filter((x) => x.hit !== null && x.i >= from && x.i < to);
      return { n: ev.length, h: ev.filter((x) => x.hit).length };
    };
    const r = count(real);
    const b = count(base);
    const ho = count(real, split);
    const hb = count(base, split);
    const { diff, lo, hi } = twoProp(r.h, r.n, b.h, b.n);
    const hold = twoProp(ho.h, ho.n, hb.h, hb.n).diff;
    let verdict: ConceptVerdict = "no-difference";
    if (r.n < minEvents) verdict = "insufficient-data";
    else if (lo !== null && lo > 0 && (hold ?? 0) > 0) verdict = "better-than-random";
    else if (hi !== null && hi < 0 && (hold ?? 0) < 0) verdict = "worse-than-random";
    const rate = r.n ? r.h / r.n : null;
    const brate = b.n ? b.h / b.n : null;
    const summary =
      verdict === "insufficient-data"
        ? `Only ${r.n} events with a complete outcome; ${minEvents} are needed before saying anything.`
        : `${pct(rate!)} of ${r.n} events vs ${pct(brate!)} for random placements (difference ${diff! >= 0 ? "+" : ""}${pct(diff!)}, 95% range ${pct(lo!)} to ${pct(hi!)}). ` +
          (verdict === "better-than-random"
            ? "Behaves differently from random on this index and timeframe, including the most recent 30% of history."
            : verdict === "worse-than-random"
              ? "Does worse than random placements here."
              : "No measurable difference from random placements here.");
    return {
      key: spec.key,
      label: spec.label,
      question: spec.question,
      horizonBars: spec.horizon,
      events: r.n,
      hits: r.h,
      rate,
      baselineEvents: b.n,
      baselineHits: b.h,
      baselineRate: brate,
      diff,
      ciLow: lo,
      ciHigh: hi,
      holdoutDiff: hold,
      holdoutEvents: ho.n,
      verdict,
      summary,
    };
  });

  return { bars: bars.length, from: bars[0]?.time ?? null, to: bars.at(-1)?.time ?? null, baselinePerEvent: per, minEvents, results };
}
