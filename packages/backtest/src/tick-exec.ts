import { equityCurve, groupStats, stats, validate, type Stats, type Validation } from "./metrics";
import type { Decision } from "./replay";
import { utcBlock } from "./simulate";

/**
 * Deriv Stage G: execution simulated tick by tick, as a Deriv multiplier
 * contract would behave. Decisions still come from closed 5-minute bars
 * (the replay); only what happens after the decision uses ticks:
 *
 *  - the contract opens at market at the first tick that reaches the entry
 *    (multipliers have no limit orders), at that tick's price;
 *  - stop loss and take profit are amounts fixed when sizing (Deriv's
 *    limit orders), so they act relative to the actual fill;
 *  - an exit happens at the first tick whose profit/loss crosses them, at
 *    that tick's price: a spike that jumps the stop shows its real loss;
 *  - the loss never exceeds the stake (Deriv's stop out);
 *  - commission is charged on every filled contract.
 *
 * Results are in R: 1R is the planned loss at the stop, commission included.
 */

export interface Ticks {
  epochs: ArrayLike<number>;
  quotes: ArrayLike<number>;
}

/** Contract terms for one direction, from Deriv (Stage F). */
export interface ContractTerms {
  multipliers: number[];
  commissionRate: number;
  stopOutFraction: number;
}

export interface TickExecRules {
  /** Seconds an unfilled setup waits before it expires (default 3 h, like 36 five-minute bars). */
  maxPendingSec: number;
  /** Seconds a contract is held before closing at market (default 24 h). */
  maxHoldSec: number;
  /** How far towards the stop out the stop may sit (sudden-move buffer, Stage F). */
  maxStopFraction: number;
}

export const DEFAULT_TICK_RULES: TickExecRules = { maxPendingSec: 3 * 3600, maxHoldSec: 24 * 3600, maxStopFraction: 0.8 };

export type TickOutcome = "target" | "stop" | "stop-out" | "time" | "expired" | "missed" | "no-contract" | "open" | "skipped";

export type Regime = "low" | "normal" | "high";

export interface TickTrade extends Decision {
  outcome: TickOutcome;
  filledAt: number | null;
  exitAt: number | null;
  fillPrice: number | null;
  exitPrice: number | null;
  multiplier: number | null;
  /** Stake per 1R of planned loss. */
  stakeR: number | null;
  commissionR: number | null;
  /** R after costs; null when never filled. */
  r: number | null;
  /** How much worse than −1R a stop came out (0 when exact), from ticks jumping the stop. */
  slippageR: number | null;
  /** Realised volatility in the hour before the decision (std of 1-minute returns). */
  volAtDecision: number | null;
  regime: Regime | null;
  /** UTC block the contract opened in. */
  block: string | null;
}

/** First index with epoch > t (binary search). */
function after(epochs: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = epochs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (epochs[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Realised volatility at each moment: standard deviation of 1-minute log
 * returns over the previous hour, using only ticks before that moment.
 */
export function volatilityAt(ticks: Ticks, t: number, windowSec = 3600): number | null {
  // Strictly before t: the decision bar closes at t, a tick at t belongs to the next bar.
  const end = after(ticks.epochs, t - 1);
  const start = after(ticks.epochs, t - 1 - windowSec);
  if (end - start < 2) return null;
  const closes: number[] = [];
  let minute = -1;
  for (let i = start; i < end; i++) {
    const m = Math.floor(ticks.epochs[i]! / 60);
    if (m !== minute) {
      closes.push(ticks.quotes[i]!);
      minute = m;
    } else closes[closes.length - 1] = ticks.quotes[i]!;
  }
  if (closes.length < 10) return null;
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i]! / closes[i - 1]!));
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  return Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / (rets.length - 1));
}

/** Highest multiplier whose stop stays inside the buffer (same rule as live sizing). */
export function chooseMultiplier(distanceFrac: number, terms: ContractTerms, maxStopFraction: number): { multiplier: number; stopFraction: number } | null {
  let best: { multiplier: number; stopFraction: number } | null = null;
  for (const m of [...terms.multipliers].sort((a, b) => a - b)) {
    const f = m * (distanceFrac + terms.commissionRate);
    if (f < terms.stopOutFraction * 0.95 && f <= maxStopFraction) best = { multiplier: m, stopFraction: f };
  }
  return best;
}

/**
 * Simulates every decision on ticks, in time order, one position per
 * strategy at a time. `terms` per direction; without terms the trade is
 * not simulated ("no-contract").
 */
export function simulateOnTicks(decisions: Decision[], ticks: Ticks, terms: { MULTUP: ContractTerms | null; MULTDOWN: ContractTerms | null }, rules: Partial<TickExecRules> = {}): TickTrade[] {
  const R = { ...DEFAULT_TICK_RULES, ...rules };
  const busyUntil = new Map<string, number>();
  const out: TickTrade[] = [];
  const lastEpoch = ticks.epochs.length ? ticks.epochs[ticks.epochs.length - 1]! : 0;
  for (const d of [...decisions].sort((a, b) => a.decidedAt - b.decidedAt || a.id.localeCompare(b.id))) {
    const base: TickTrade = { ...d, outcome: "open", filledAt: null, exitAt: null, fillPrice: null, exitPrice: null, multiplier: null, stakeR: null, commissionR: null, r: null, slippageR: null, volAtDecision: volatilityAt(ticks, d.decidedAt), regime: null, block: null };
    if ((busyUntil.get(d.modelId) ?? -Infinity) > d.decidedAt) {
      out.push({ ...base, outcome: "skipped" });
      continue;
    }
    const bull = d.direction === "bullish";
    const t = terms[bull ? "MULTUP" : "MULTDOWN"];
    const dist = Math.abs(d.entry - d.stop) / d.entry;
    const choice = t ? chooseMultiplier(dist, t, R.maxStopFraction) : null;
    if (!t || !choice) {
      out.push({ ...base, outcome: "no-contract" });
      continue;
    }
    // Stake for a planned loss of exactly 1R at the planned entry and stop.
    const stakeR = 1 / choice.stopFraction;
    const commissionR = stakeR * choice.multiplier * t.commissionRate;
    const tpR = stakeR * choice.multiplier * (Math.abs(d.target - d.entry) / d.entry) - commissionR;
    const sign = bull ? 1 : -1;
    const pnlR = (fill: number, q: number) => Math.max(stakeR * choice.multiplier * sign * ((q - fill) / fill) - commissionR, -stakeR * t.stopOutFraction);

    let i = after(ticks.epochs, d.decidedAt);
    const pendingEnd = d.decidedAt + R.maxPendingSec;
    let fill: number | null = null;
    let filledAt: number | null = null;
    for (; i < ticks.epochs.length; i++) {
      const e = ticks.epochs[i]!;
      const q = ticks.quotes[i]!;
      if (e > pendingEnd) break;
      if (bull ? q <= d.entry : q >= d.entry) {
        fill = q;
        filledAt = e;
        break;
      }
      if (bull ? q >= d.target : q <= d.target) {
        out.push({ ...base, outcome: "missed", exitAt: e, multiplier: choice.multiplier, stakeR });
        busyUntil.set(d.modelId, e);
        fill = NaN;
        break;
      }
    }
    if (fill !== null && Number.isNaN(fill)) continue;
    if (fill === null) {
      const ended = i < ticks.epochs.length || lastEpoch >= pendingEnd;
      out.push({ ...base, outcome: ended ? "expired" : "open", exitAt: ended ? pendingEnd : null, multiplier: choice.multiplier, stakeR });
      busyUntil.set(d.modelId, ended ? pendingEnd : Infinity);
      continue;
    }
    const holdEnd = filledAt! + R.maxHoldSec;
    let exit: { at: number; price: number; outcome: TickOutcome; r: number } | null = null;
    for (i = i + 1; i < ticks.epochs.length; i++) {
      const e = ticks.epochs[i]!;
      const q = ticks.quotes[i]!;
      const p = pnlR(fill, q);
      if (p <= -stakeR * t.stopOutFraction + 1e-9) {
        exit = { at: e, price: q, outcome: "stop-out", r: p };
        break;
      }
      if (p <= -1) {
        exit = { at: e, price: q, outcome: "stop", r: p };
        break;
      }
      if (p >= tpR) {
        exit = { at: e, price: q, outcome: "target", r: p };
        break;
      }
      if (e >= holdEnd) {
        exit = { at: e, price: q, outcome: "time", r: p };
        break;
      }
    }
    const filled = { ...base, filledAt, fillPrice: fill, multiplier: choice.multiplier, stakeR: Math.round(stakeR * 1000) / 1000, commissionR: Math.round(commissionR * 1000) / 1000, block: utcBlock(filledAt!) };
    if (!exit) {
      out.push(filled);
      busyUntil.set(d.modelId, Infinity);
      continue;
    }
    const r = Math.round(exit.r * 1000) / 1000;
    out.push({ ...filled, outcome: exit.outcome, exitAt: exit.at, exitPrice: exit.price, r, slippageR: exit.outcome === "stop" || exit.outcome === "stop-out" ? Math.round(Math.max(0, -1 - r) * 1000) / 1000 : 0 });
    busyUntil.set(d.modelId, exit.at);
  }
  return assignRegimes(out);
}

/**
 * Low / normal / high volatility by terciles of the volatility at decision
 * across this run. Descriptive only: the thresholds use the whole test
 * period and never feed back into decisions.
 */
export function assignRegimes(trades: TickTrade[]): TickTrade[] {
  const vols = trades.map((t) => t.volAtDecision).filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (vols.length < 3) return trades;
  const q1 = vols[Math.floor(vols.length / 3)]!;
  const q2 = vols[Math.floor((2 * vols.length) / 3)]!;
  return trades.map((t) => ({ ...t, regime: t.volAtDecision === null ? null : t.volAtDecision < q1 ? "low" : t.volAtDecision < q2 ? "normal" : "high" }));
}

export interface TickReport {
  execution: "ticks";
  overall: Stats;
  outcomes: Record<TickOutcome, number>;
  byModel: Array<{ modelId: string; modelName: string; confirmedSetups: number; stats: Stats; validation: Validation }>;
  byRegime: Array<{ key: string; stats: Stats }>;
  regimeThresholds: { low: number; high: number } | null;
  byDirection: Array<{ key: string; stats: Stats }>;
  bySession: Array<{ key: string; stats: Stats }>;
  equity: Array<{ time: number; equityR: number }>;
  contract: { avgMultiplier: number | null; avgCommissionR: number | null; stopsWithSlippage: number; worstR: number | null; stopOuts: number };
  avgBarsHeld: number | null;
}

const finished = (t: TickTrade) => t.r !== null && (t.outcome === "target" || t.outcome === "stop" || t.outcome === "stop-out" || t.outcome === "time");

export function buildTickReport(trades: TickTrade[], modelIds: string[], names: Record<string, string>, confirmedSetups: Record<string, number>): TickReport {
  const done = trades.filter(finished).map((t) => ({ ...t, time: t.exitAt!, r: t.r! }));
  const outcomes = { target: 0, stop: 0, "stop-out": 0, time: 0, expired: 0, missed: 0, "no-contract": 0, open: 0, skipped: 0 } as Record<TickOutcome, number>;
  for (const t of trades) outcomes[t.outcome]++;
  const vols = trades.map((t) => t.volAtDecision).filter((v): v is number => v !== null).sort((a, b) => a - b);
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 1000) / 1000 : null);
  const order = { low: 0, normal: 1, high: 2 } as Record<string, number>;
  return {
    execution: "ticks",
    overall: stats(done),
    outcomes,
    byModel: modelIds.map((id) => {
      const mine = done.filter((t) => t.modelId === id);
      return { modelId: id, modelName: names[id] ?? id, confirmedSetups: confirmedSetups[id] ?? 0, stats: stats(mine), validation: validate(mine) };
    }),
    byRegime: groupStats(done, (t) => t.regime).sort((a, b) => (order[a.key] ?? 9) - (order[b.key] ?? 9)),
    regimeThresholds: vols.length >= 3 ? { low: vols[Math.floor(vols.length / 3)]!, high: vols[Math.floor((2 * vols.length) / 3)]! } : null,
    byDirection: groupStats(done, (t) => (t.direction === "bullish" ? "Long" : "Short")),
    bySession: groupStats(done, (t) => t.block),
    equity: equityCurve(done),
    contract: {
      avgMultiplier: avg(done.map((t) => t.multiplier!)),
      avgCommissionR: avg(done.map((t) => t.commissionR!)),
      stopsWithSlippage: done.filter((t) => (t.slippageR ?? 0) > 0.05).length,
      worstR: done.length ? Math.min(...done.map((t) => t.r)) : null,
      stopOuts: done.filter((t) => t.outcome === "stop-out").length,
    },
    avgBarsHeld: done.length ? Math.round((done.reduce((s, t) => s + (t.exitAt! - t.filledAt!) / 300, 0) / done.length) * 10) / 10 : null,
  };
}
