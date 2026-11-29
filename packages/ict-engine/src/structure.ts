import { body, isBear, isBull, range } from "./indicators";
import type { Swing } from "./swings";
import type { Bar, Detection, Direction, EngineParams } from "./types";

/** Displacement: a strong-bodied candle relative to recent volatility. */
export function isDisplacement(b: Bar, atr: number | undefined, p: EngineParams): boolean {
  if (atr === undefined || atr <= 0) return false;
  const r = range(b);
  return body(b) >= p.displacementAtr * atr && r > 0 && body(b) / r >= p.displacementBodyRatio;
}

export function displacementDetections(bars: Bar[], atr: Array<number | undefined>, tf: string, p: EngineParams): Detection[] {
  const out: Detection[] = [];
  bars.forEach((b, i) => {
    if (!isDisplacement(b, atr[i], p)) return;
    const dir: Direction = isBull(b) ? "bullish" : "bearish";
    out.push({
      id: `displacement:${tf}:${b.time}`,
      concept: "displacement",
      direction: dir,
      timeframe: tf,
      formedAt: b.time,
      confirmedAt: b.time,
      low: b.low,
      high: b.high,
      states: [{ state: "confirmed", at: b.time }],
      evidence: {
        rule: `Body ≥ ${p.displacementAtr} × ATR(${p.atrPeriod}) and body ≥ ${p.displacementBodyRatio * 100}% of range`,
        params: { atrPeriod: p.atrPeriod, k: p.displacementAtr, bodyRatio: p.displacementBodyRatio },
        bars: [b.time],
        measured: { body: body(b), atr: atr[i]!, bodyRatio: body(b) / range(b) },
      },
      explanation: `${dir === "bullish" ? "Bullish" : "Bearish"} displacement: body ${(body(b) / atr[i]!).toFixed(2)}× ATR.`,
      tags: {},
    });
  });
  return out;
}

export interface StructureResult {
  detections: Detection[];
  /** Trend after the last bar: direction of the last BOS/MSS. */
  trend: Direction | null;
}

/**
 * Break of Structure and Market Structure Shift.
 *
 * Walks bars in order. At bar j only swings confirmed before j are known.
 * A candle CLOSE beyond the most recent confirmed, unbroken swing is a
 * break (a wick alone is not). A break in the direction of the current
 * trend (or the first break) is a BOS; a break against it is an MSS.
 * Each MSS records whether displacement occurred within the last 3 bars;
 * whether liquidity was swept first is added by the analyser.
 */
export function structureDetections(bars: Bar[], swings: Swing[], atr: Array<number | undefined>, tf: string, p: EngineParams): StructureResult {
  const out: Detection[] = [];
  const byConfirm = new Map<number, Swing[]>();
  for (const s of swings) {
    const list = byConfirm.get(s.confirmIndex) ?? [];
    list.push(s);
    byConfirm.set(s.confirmIndex, list);
  }
  let trend: Direction | null = null;
  let refHigh: Swing | null = null;
  let refLow: Swing | null = null;

  for (let j = 0; j < bars.length; j++) {
    const b = bars[j]!;
    const breaks: Array<{ dir: Direction; swing: Swing }> = [];
    if (refHigh && b.close > refHigh.price) breaks.push({ dir: "bullish", swing: refHigh });
    if (refLow && b.close < refLow.price) breaks.push({ dir: "bearish", swing: refLow });

    for (const br of breaks) {
      const kind = trend !== null && trend !== br.dir ? "mss" : "bos";
      const disp = [j, j - 1, j - 2].some((k) => k >= 0 && isDisplacement(bars[k]!, atr[k], p) && (br.dir === "bullish" ? isBull(bars[k]!) : isBear(bars[k]!)));
      // Leg extreme: lowest low (bullish break) / highest high since the broken swing.
      let ext = br.swing.index;
      for (let k = br.swing.index; k <= j; k++) {
        if (br.dir === "bullish" ? bars[k]!.low < bars[ext]!.low : bars[k]!.high > bars[ext]!.high) ext = k;
      }
      out.push({
        id: `${kind}:${tf}:${b.time}:${br.dir}`,
        concept: kind,
        direction: br.dir,
        timeframe: tf,
        formedAt: br.swing.time,
        confirmedAt: b.time,
        low: br.swing.price,
        high: br.swing.price,
        states: [{ state: "confirmed", at: b.time }],
        evidence: {
          rule:
            kind === "bos"
              ? `Candle closed ${br.dir === "bullish" ? "above" : "below"} the last confirmed swing ${br.dir === "bullish" ? "high" : "low"} in the direction of the trend`
              : `Candle closed ${br.dir === "bullish" ? "above" : "below"} the last confirmed swing ${br.dir === "bullish" ? "high" : "low"} against the prior ${trend} trend`,
          params: { swingStrength: p.swingStrength, closeRequired: true },
          bars: [br.swing.time, bars[ext]!.time, b.time],
          measured: { level: br.swing.price, close: b.close },
        },
        explanation:
          kind === "bos"
            ? `${br.dir === "bullish" ? "Bullish" : "Bearish"} break of structure: close ${b.close} beyond swing ${br.swing.price}.`
            : `${br.dir === "bullish" ? "Bullish" : "Bearish"} market structure shift: the ${trend} trend's protected swing at ${br.swing.price} was closed through.${disp ? " Displacement present." : " No displacement within 3 bars."}`,
        tags: { withDisplacement: disp, legExtremeTime: bars[ext]!.time, legExtremePrice: br.dir === "bullish" ? bars[ext]!.low : bars[ext]!.high, brokenSwingTime: br.swing.time },
      });
      trend = br.dir;
      if (br.dir === "bullish") refHigh = null;
      else refLow = null;
    }

    // Swings confirmed by this bar's close become known for the next bar.
    for (const s of byConfirm.get(j) ?? []) {
      if (s.kind === "high") refHigh = s;
      else refLow = s;
    }
  }
  return { detections: out, trend };
}

/**
 * Change in State of Delivery. After a run of at least `cisdMinRun`
 * same-direction candles whose combined range is ≥ `cisdMinRunAtr` × ATR,
 * a candle closing beyond the OPEN of the first candle in that run marks a
 * change in delivery. Fires once per run.
 */
export function cisdDetections(bars: Bar[], atr: Array<number | undefined>, tf: string, p: EngineParams): Detection[] {
  const out: Detection[] = [];
  type Run = { dir: Direction; start: number; end: number; used: boolean };
  let current: Run | null = null;
  let lastBear: Run | null = null;
  let lastBull: Run | null = null;

  for (let j = 0; j < bars.length; j++) {
    const b = bars[j]!;
    const dir: Direction | null = isBull(b) ? "bullish" : isBear(b) ? "bearish" : null;
    // A run ends at j-1 when this bar is not in its direction; that run is
    // fully known before bar j closes, so bar j may complete a CISD.
    if (current && current.dir !== dir) {
      if (current.end - current.start + 1 >= p.cisdMinRun) {
        if (current.dir === "bearish") lastBear = current;
        else lastBull = current;
      }
      current = null;
    }
    for (const run of [lastBear, lastBull]) {
      if (!run || run.used) continue;
      const first = bars[run.start]!;
      const runHigh = Math.max(...bars.slice(run.start, run.end + 1).map((x) => x.high));
      const runLow = Math.min(...bars.slice(run.start, run.end + 1).map((x) => x.low));
      const a = atr[run.end];
      const bigEnough = a !== undefined && runHigh - runLow >= p.cisdMinRunAtr * a;
      if (!bigEnough) continue;
      const fires = run.dir === "bearish" ? b.close > first.open : b.close < first.open;
      if (!fires) continue;
      run.used = true;
      const dir: Direction = run.dir === "bearish" ? "bullish" : "bearish";
      out.push({
        id: `cisd:${tf}:${b.time}:${dir}`,
        concept: "cisd",
        direction: dir,
        timeframe: tf,
        formedAt: first.time,
        confirmedAt: b.time,
        low: first.open,
        high: first.open,
        states: [{ state: "confirmed", at: b.time }],
        evidence: {
          rule: `Close beyond the open of the first candle of the prior ${run.end - run.start + 1}-candle ${run.dir} run`,
          params: { minRun: p.cisdMinRun, minRunAtr: p.cisdMinRunAtr },
          bars: [...bars.slice(run.start, run.end + 1).map((x) => x.time), b.time],
          measured: { runOpen: first.open, close: b.close },
        },
        explanation: `${dir === "bullish" ? "Bullish" : "Bearish"} change in state of delivery: close ${b.close} beyond ${first.open}.`,
        tags: {},
      });
    }

    // Extend or start the run of same-direction candles (a doji ends a run).
    if (dir && current) current.end = j;
    else if (dir) current = { dir, start: j, end: j, used: false };
  }
  return out;
}
