/**
 * ICT engine types. Every detection records when it became knowable
 * (`confirmedAt`) and every later change as a timestamped state, so the
 * picture at any past moment can be reconstructed exactly (no repainting,
 * no look-ahead).
 */

/** A completed bar. The engine never receives a still-forming bar. */
export interface Bar {
  /** Bar open time, UTC epoch seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type Direction = "bullish" | "bearish";

export type Concept =
  | "swing-high"
  | "swing-low"
  | "bos"
  | "mss"
  | "cisd"
  | "displacement"
  | "fvg"
  | "bpr"
  | "order-block"
  | "breaker"
  | "equal-highs"
  | "equal-lows"
  | "liquidity-sweep"
  | "pdh"
  | "pdl"
  | "pwh"
  | "pwl"
  | "asia-high"
  | "asia-low";

export interface StateChange {
  state: string;
  /** Time (bar open, UTC s) of the bar whose close caused the change. */
  at: number;
  note?: string;
}

export interface Evidence {
  /** Plain statement of the rule that fired. */
  rule: string;
  /** Thresholds used, e.g. { atrPeriod: 14, k: 1.5 }. */
  params: Record<string, number | string | boolean>;
  /** Open times of the bars the rule looked at. */
  bars: number[];
  /** Measured values, e.g. { body: 0.0012, atr: 0.0007 }. */
  measured?: Record<string, number>;
}

export interface Detection {
  /** Deterministic: same input → same id. */
  id: string;
  concept: Concept;
  direction: Direction | null;
  timeframe: string;
  /** Open time of the first bar the pattern uses. */
  formedAt: number;
  /** Open time of the bar whose close confirmed the pattern. */
  confirmedAt: number;
  /** Single level (low === high) or a zone. */
  low: number;
  high: number;
  /** Starts with the initial state at `confirmedAt`; appended as price evolves. */
  states: StateChange[];
  evidence: Evidence;
  explanation: string;
  /** Extra facts other rules or models may use. */
  tags: Record<string, boolean | number | string>;
}

export type DayConvention = "forex-ny-17" | "utc";

export interface EngineParams {
  atrPeriod: number;
  /** Fractal swing: bars required on each side. */
  swingStrength: number;
  /** Displacement: body ≥ k × ATR … */
  displacementAtr: number;
  /** … and body ≥ this share of the bar range. */
  displacementBodyRatio: number;
  /** Minimum FVG size as a multiple of ATR. */
  fvgMinAtr: number;
  /** Equal highs/lows tolerance as a multiple of ATR. */
  equalTolAtr: number;
  /** Bars allowed for price to close back inside after a wick beyond a level. */
  sweepCloseBackBars: number;
  /** CISD: minimum length of the opposing candle run. */
  cisdMinRun: number;
  /** CISD: minimum size of the opposing run as a multiple of ATR. */
  cisdMinRunAtr: number;
  /** How far back (bars) to look for the order-block candle from the leg extreme. */
  obLookback: number;
  /** Share of the dealing range treated as "equilibrium" either side of 50%. */
  equilibriumBand: number;
  /** Only the most recent N swing levels per side are tracked as liquidity. */
  maxTrackedLevels: number;
  /**
   * Volatility yardstick: Wilder ATR, or the median true range of recent
   * bars (robust to spikes, used on Boom/Crash and Jump indices).
   */
  atrMethod: "wilder" | "median";
  /** Smallest zone (FVG) in price units, e.g. a few price steps on Step indices. */
  minZoneSize: number;
  /**
   * Bars with a range of at least this multiple of the usual range are
   * sudden moves (spikes, jumps); patterns they create are tagged
   * `spikeDriven`. 0 turns this off.
   */
  spikeMultiple: number;
}

export const DEFAULT_PARAMS: EngineParams = {
  atrPeriod: 14,
  swingStrength: 2,
  displacementAtr: 1.5,
  displacementBodyRatio: 0.6,
  fvgMinAtr: 0.25,
  equalTolAtr: 0.1,
  sweepCloseBackBars: 1,
  cisdMinRun: 2,
  cisdMinRunAtr: 1,
  obLookback: 5,
  equilibriumBand: 0.05,
  maxTrackedLevels: 50,
  atrMethod: "wilder",
  minZoneSize: 0,
  spikeMultiple: 0,
};

/** Swing strength by timeframe: 2 intraday, 3 on 4H and above. */
export function defaultSwingStrength(timeframe: string): number {
  return ["4H", "8H", "D", "W", "M"].includes(timeframe) ? 3 : 2;
}

/** State of a detection at time t (latest change at or before t). */
export function stateAt(d: Detection, t: number): string | null {
  let s: string | null = null;
  for (const c of d.states) {
    if (c.at <= t) s = c.state;
    else break;
  }
  return s;
}
