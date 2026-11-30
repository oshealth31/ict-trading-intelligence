import { atrSeries, medianRangeSeries, suddenMoveTimes } from "./indicators";
import { fvgDetections } from "./fvg";
import { liquidityDetections } from "./liquidity";
import { orderBlockDetections } from "./orderblocks";
import { dealingRange, type DealingRange } from "./range";
import { cisdDetections, displacementDetections, structureDetections } from "./structure";
import { findSwings, swingDetections } from "./swings";
import { DEFAULT_PARAMS, defaultSwingStrength, stateAt, type Bar, type Detection, type Direction, type EngineParams } from "./types";

export const ENGINE_VERSION = "0.5.0";

const SPIKE_SENSITIVE = new Set(["displacement", "fvg", "bpr", "order-block", "breaker", "bos", "mss", "cisd"]);

/** The swing bar's own time is stored in the id after the timeframe. */
function swingTime(d: Detection): number {
  return Number(d.id.split(":").at(-1));
}

export interface AnalysisInput {
  bars: Bar[];
  timeframe: string;
  /** Key levels (PDH/PDL/…) built from intraday bars, if available. */
  keyLevels?: Detection[];
  params?: Partial<EngineParams>;
}

export interface Analysis {
  engineVersion: string;
  timeframe: string;
  params: EngineParams;
  /** Open time of the last bar analysed. */
  asOf: number | null;
  barCount: number;
  trend: Direction | null;
  lastStructure: Detection | null;
  dealingRange: DealingRange | null;
  detections: Detection[];
  /** Unswept, untaken liquidity nearest to the last close. */
  liquidityTargets: { above: Detection | null; below: Detection | null };
}

/**
 * Runs every detector over completed bars. Detectors only look at bars up
 * to the one they are processing, so running on a prefix of the series
 * gives exactly the detections (and state histories) that existed at that
 * point. The no-repaint replay test checks this property.
 */
export function analyze(input: AnalysisInput): Analysis {
  const bars = input.bars;
  const p: EngineParams = { ...DEFAULT_PARAMS, swingStrength: defaultSwingStrength(input.timeframe), ...input.params };
  const tf = input.timeframe;
  const atr = p.atrMethod === "median" ? medianRangeSeries(bars, Math.max(30, p.atrPeriod * 3)) : atrSeries(bars, p.atrPeriod);
  const swings = findSwings(bars, p.swingStrength);
  const lastTime = bars.at(-1)?.time ?? -Infinity;

  // Key levels are copied so state stamping never leaks between analyses,
  // and only levels known by the last bar are used.
  const keys = (input.keyLevels ?? []).filter((k) => k.confirmedAt <= lastTime).map((k) => ({ ...k, states: [...k.states], tags: { ...k.tags } }));

  const structure = structureDetections(bars, swings, atr, tf, p);
  const liquidity = liquidityDetections(bars, swings, atr, keys, tf, p);
  const sweeps = liquidity.filter((d) => d.concept === "liquidity-sweep");

  // MSS: did opposite-side liquidity get swept during the leg before it?
  for (const s of structure.detections) {
    if (s.concept !== "mss") continue;
    const want = s.direction === "bullish" ? "bullish" : "bearish"; // a sell-side sweep is a bullish sweep
    const from = Number(s.tags.brokenSwingTime);
    const prior = sweeps.find((w) => w.direction === want && w.confirmedAt >= from && w.confirmedAt <= s.confirmedAt);
    s.tags.afterSweep = !!prior;
    if (prior) {
      s.tags.sweepId = prior.id;
      s.explanation += ` Preceded by a ${prior.tags.side} sweep at ${prior.evidence.measured?.level}.`;
    }
  }

  // Swings carry their liquidity history (untouched → swept / taken).
  const poolById = new Map(liquidity.filter((d) => d.concept === "swing-high" || d.concept === "swing-low").map((d) => [d.id, d]));
  const swingDets = swingDetections(bars, swings, tf, p.swingStrength).map((d) => {
    const pool = poolById.get(`pool:${tf}:${swingTime(d)}:${d.concept === "swing-high" ? "high" : "low"}`);
    if (pool) {
      d.states = pool.states.map((st) => ({ ...st }));
      d.tags = { ...d.tags, ...pool.tags };
    }
    return d;
  });

  const detections = [
    ...swingDets,
    ...displacementDetections(bars, atr, tf, p),
    ...structure.detections,
    ...cisdDetections(bars, atr, tf, p),
    ...fvgDetections(bars, atr, tf, p),
    ...orderBlockDetections(bars, structure.detections, tf, p),
    ...liquidity.filter((d) => d.concept !== "swing-high" && d.concept !== "swing-low"),
    ...keys,
  ].sort((a, b) => a.confirmedAt - b.confirmedAt || a.id.localeCompare(b.id));

  // Sudden moves (spikes, jumps) are random on synthetic indices: patterns
  // they create are kept and shown, but tagged so models do not read them
  // as ICT displacement.
  const spikes = suddenMoveTimes(bars, p.spikeMultiple);
  if (spikes.size) {
    for (const d of detections) {
      if (!SPIKE_SENSITIVE.has(d.concept)) continue;
      if (spikes.has(d.confirmedAt) || d.evidence.bars.some((t) => spikes.has(t))) {
        d.tags.spikeDriven = true;
        d.explanation += " Formed by a sudden move (spike or jump), which is random on this index; not treated as ICT displacement.";
      }
    }
  }

  const lastStructure = [...structure.detections].reverse()[0] ?? null;
  const lastClose = bars.at(-1)?.close;
  const pools = [...liquidity.filter((d) => ["swing-high", "swing-low", "equal-highs", "equal-lows"].includes(d.concept)), ...keys].filter((d) => stateAt(d, lastTime) === "untouched");
  let above: Detection | null = null;
  let below: Detection | null = null;
  if (lastClose !== undefined) {
    for (const d of pools) {
      const price = d.tags.side === "buy-side" ? d.high : d.low;
      if (d.tags.side === "buy-side" && price > lastClose && (!above || price < above.high)) above = d;
      if (d.tags.side === "sell-side" && price < lastClose && (!below || price > below.low)) below = d;
    }
  }

  return {
    engineVersion: ENGINE_VERSION,
    timeframe: tf,
    params: p,
    asOf: bars.at(-1)?.time ?? null,
    barCount: bars.length,
    trend: structure.trend,
    lastStructure,
    dealingRange: dealingRange(bars, swings, p),
    detections,
    liquidityTargets: { above, below },
  };
}
