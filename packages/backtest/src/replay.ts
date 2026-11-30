import { analyze, keyLevels, multiTimeframe, type Analysis, type Bar, type EngineParams, type MultiTimeframe } from "@ict/ict-engine";
import { modelsFor, type ModelConfig, type ModelId, type ModelResult } from "@ict/ict-models";
import { dailyToMonthly, dailyToWeekly } from "@ict/market-data";
import { DEFAULT_RULES, stepTrade, type SimRules, type SimTrade } from "./simulate";

export const BACKTEST_ENGINE_VERSION = "0.11.0";

/** Timeframes the replay reads. W and M are built from D as of each moment. */
export const REPLAY_TIMEFRAMES = ["5M", "15M", "1H", "4H", "D"] as const;
export type ReplayTf = (typeof REPLAY_TIMEFRAMES)[number];

const SECONDS: Record<ReplayTf, number> = { "5M": 300, "15M": 900, "1H": 3600, "4H": 14400, D: 86400 };

export interface ReplayInput {
  market: "forex" | "deriv";
  /** Closed historical bars per timeframe, oldest first. Forming bars must be excluded. */
  bars: Record<ReplayTf, Bar[]>;
  models: ModelId[];
  /** Only setups confirmed in [from, to] are traded (epoch seconds). Defaults: after warm-up → end. */
  from?: number;
  to?: number;
  rules?: Partial<SimRules>;
  /** Bars per analysis window, as in live analysis. */
  window?: number;
  /** Engine settings per timeframe (synthetic family settings), as in live analysis. */
  engineParams?: Partial<Record<ReplayTf, Partial<EngineParams>>>;
  /** Strategy settings shared by every model (e.g. a family's stop buffer). */
  modelConfig?: Partial<ModelConfig>;
  /** Synthetic index being replayed (symbol and family). */
  synthetic?: { symbol: string; family: string | null };
  /**
   * Record every confirmed setup as a decision and do not simulate fills on
   * bars: execution is then simulated elsewhere (on ticks, Deriv Stage G).
   */
  decisionsOnly?: boolean;
  /** Called every `progressEvery` steps; awaiting it lets a server stay responsive. */
  onProgress?: (done: number, total: number) => void | Promise<void>;
  progressEvery?: number;
}

export interface ReplayResult {
  engineVersion: string;
  trades: SimTrade[];
  steps: number;
  firstDecisionAt: number | null;
  lastBarAt: number | null;
  /** Setups seen per model (confirmed at least once), including ones not filled. */
  confirmedSetups: Record<string, number>;
  /** With decisionsOnly: every confirmed setup, in time order. */
  decisions: Decision[];
  notes: string[];
}

/** A confirmed setup at the close of a 5-minute bar: what a trader would act on. */
export interface Decision {
  id: string;
  modelId: string;
  setupKey: string;
  direction: "bullish" | "bearish";
  /** Close time of the bar the setup was confirmed on. */
  decidedAt: number;
  entry: number;
  stop: number;
  target: number;
  plannedRR: number | null;
}

/** Number of bars in `bars` that have closed by time `t` (bars sorted, bar closes at time + seconds). */
function closedCount(bars: Bar[], seconds: number, t: number, from: number): number {
  let i = from;
  while (i < bars.length && bars[i]!.time + seconds <= t) i++;
  return i;
}

/**
 * Walk forward through history one 5-minute bar at a time. At each close the
 * engine and models see exactly what they would have seen live: only bars that
 * had closed by then, in windows of the live size. A confirmed setup becomes a
 * limit order that is filled and managed on the following bars only.
 */
export async function replay(input: ReplayInput): Promise<ReplayResult> {
  const rules: SimRules = { ...DEFAULT_RULES, sessions: input.market === "forex" ? "forex" : "utc-blocks", ...input.rules };
  const W = input.window ?? 300;
  const models = modelsFor(input.market).filter((m) => input.models.includes(m.id));
  const base = input.bars["5M"];
  const keyConv = input.market === "forex" ? "forex-ny-17" : "utc";

  const idx: Record<ReplayTf, number> = { "5M": 0, "15M": 0, "1H": 0, "4H": 0, D: 0 };
  const cache: Partial<Record<ReplayTf | "W" | "M", Analysis>> = {};
  let keys: ReturnType<typeof keyLevels> = [];
  let mtf: MultiTimeframe | null = null;

  const trades: SimTrade[] = [];
  const open: Array<{ t: SimTrade; pending: number }> = [];
  const seen = new Set<string>();
  const confirmedSetups: Record<string, number> = {};
  const decisions: Decision[] = [];
  const warmup = Math.min(100, W);
  const total = base.length;
  const every = input.progressEvery ?? 200;
  let firstDecision: number | null = null;

  for (let i = 0; i < total; i++) {
    const bar = base[i]!;
    const t = bar.time + SECONDS["5M"];

    // 1. Manage open orders and trades with the bar that just closed (decided before it opened).
    for (let k = open.length - 1; k >= 0; k--) {
      const o = open[k]!;
      if (bar.time < o.t.decidedAt) continue;
      const next = stepTrade(o.t, bar, SECONDS["5M"], rules, o.pending);
      if (next.filledAt === null) o.pending++;
      if (next.outcome !== "open") {
        trades.push(next);
        open.splice(k, 1);
      } else o.t = next;
    }

    // 2. Refresh every timeframe whose bar closed by t.
    let changed = false;
    // Higher timeframes first, so the 1H key levels are current for 15M/5M.
    for (const tf of [...REPLAY_TIMEFRAMES].reverse()) {
      const n = closedCount(input.bars[tf], SECONDS[tf], t, idx[tf]);
      if (n === idx[tf] && cache[tf]) continue;
      idx[tf] = n;
      if (n === 0) continue;
      if (tf === "1H") keys = keyLevels(input.bars["1H"].slice(Math.max(0, n - 24 * 21), n), keyConv, 3600, "key");
      cache[tf] = analyze({ bars: input.bars[tf].slice(Math.max(0, n - W), n), timeframe: tf, keyLevels: keys, params: input.engineParams?.[tf] });
      if (tf === "D") {
        const daily = input.bars.D.slice(Math.max(0, n - 31 * 60), n).map((b) => ({ ...b, complete: true }));
        const weekly = dailyToWeekly(daily, t).filter((c) => c.complete);
        const monthly = dailyToMonthly(daily, t).filter((c) => c.complete);
        if (weekly.length) cache.W = analyze({ bars: weekly.slice(-104), timeframe: "W", keyLevels: [] });
        if (monthly.length) cache.M = analyze({ bars: monthly.slice(-60), timeframe: "M", keyLevels: [] });
      }
      changed = true;
    }
    if (changed) mtf = multiTimeframe(Object.values(cache).filter((a): a is Analysis => !!a));

    if (input.onProgress && i % every === 0) await input.onProgress(i, total);

    // 3. Evaluate models once enough history exists.
    if (idx["5M"] < warmup || idx["1H"] < 50 || !cache["5M"]) continue;
    if (input.from !== undefined && t < input.from) continue;
    if (input.to !== undefined && t > input.to) continue;

    const context = cache["1H"] ?? null;
    for (const m of models) {
      const use15 = m.entryTimeframe === "15M" && cache["15M"] && idx["15M"] >= warmup / 3;
      const entry = use15 ? cache["15M"]! : cache["5M"];
      const entryBars = use15 ? input.bars["15M"].slice(Math.max(0, idx["15M"] - W), idx["15M"]) : base.slice(Math.max(0, i + 1 - W), i + 1);
      const res: ModelResult = m.evaluate({ market: input.market, entry, entryBars, context, mtf, config: input.modelConfig, synthetic: input.synthetic });
      if (res.status !== "Confirmed setup" || !res.plan || !res.plan.targets[0] || seen.has(res.setupKey)) continue;
      seen.add(res.setupKey);
      confirmedSetups[m.id] = (confirmedSetups[m.id] ?? 0) + 1;
      if (input.decisionsOnly) {
        firstDecision ??= t;
        decisions.push({ id: `${m.id}-${t}`, modelId: m.id, setupKey: res.setupKey, direction: res.plan.direction, decidedAt: t, entry: res.plan.entry.refined, stop: res.plan.stop, target: res.plan.targets[0].price, plannedRR: res.plan.rr });
        continue;
      }
      if (open.some((o) => o.t.modelId === m.id)) continue; // one position per model at a time
      firstDecision ??= t;
      open.push({
        pending: 0,
        t: {
          id: `${m.id}-${t}`,
          modelId: m.id,
          setupKey: res.setupKey,
          direction: res.plan.direction,
          decidedAt: t,
          filledAt: null,
          exitAt: null,
          entry: res.plan.entry.refined,
          stop: res.plan.stop,
          target: res.plan.targets[0].price,
          plannedRR: res.plan.rr,
          exit: null,
          outcome: "open",
          r: null,
          barsHeld: 0,
          session: null,
        },
      });
    }
  }

  if (input.onProgress) await input.onProgress(total, total);
  return {
    engineVersion: BACKTEST_ENGINE_VERSION,
    trades: [...trades, ...open.map((o) => o.t)].sort((a, b) => a.decidedAt - b.decidedAt),
    steps: total,
    firstDecisionAt: firstDecision,
    lastBarAt: base.at(-1) ? base.at(-1)!.time + SECONDS["5M"] : null,
    confirmedSetups,
    decisions,
    notes: [
      "Decisions use only bars closed at the time; fills and exits use later bars only.",
      "Limit entry at the planned entry; stop and target in one bar count as a stop; exits at TP1 only.",
      "Historical news windows are not applied (the free calendar covers upcoming events only).",
      "1-minute data is not used; weekly and monthly bias are built from daily bars.",
    ],
  };
}
