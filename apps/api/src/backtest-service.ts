import { buildReport, replay, REPLAY_TIMEFRAMES, type ReplayTf } from "@ict/backtest";
import type { Bar } from "@ict/ict-engine";
import type { MarketDataProvider } from "@ict/market-data";
import { syntheticEngineParams, type Bar as EngineBar, type EngineParams } from "@ict/ict-engine";
import { syntheticModelConfig, type ModelId } from "@ict/ict-models";
import type { BacktestRun, Store } from "./db";

export interface BacktestParams {
  models: ModelId[];
  /** 5-minute bars to replay (after warm-up). */
  bars: number;
  /** Round-trip cost in price units, already converted from pips. */
  costPrice: number;
  /** As entered, for display. */
  costLabel: string;
  /** Synthetic family, so the replay uses the same settings as live analysis. */
  family?: string | null;
}

export const MIN_BARS = 500;
export const MAX_BARS = 10_000;
const WARMUP = 300;
const SECONDS: Record<ReplayTf, number> = { "5M": 300, "15M": 900, "1H": 3600, "4H": 14400, D: 86400 };
const PAGE = 5000;

export interface BacktestServiceDeps {
  store: Store;
  provider: MarketDataProvider;
  now?: () => number;
}

/**
 * Runs backtests one at a time in the API process. The replay yields to the
 * event loop regularly so the server keeps answering while it works.
 */
export function createBacktestService(deps: BacktestServiceDeps) {
  const now = deps.now ?? (() => Date.now());
  const nowS = () => Math.floor(now() / 1000);
  const queue: string[] = [];
  const active = new Set<string>();
  let working = false;

  /** Page backwards through provider history until `count` closed bars are collected or history ends. */
  async function loadHistory(symbol: string, tf: ReplayTf, count: number, onDecimals?: (d: number) => void): Promise<Bar[]> {
    const byTime = new Map<number, Bar>();
    let end: number | undefined;
    while (byTime.size < count) {
      const s = await deps.provider.getCandles(symbol, tf, { count: Math.min(PAGE, count - byTime.size + 1), ...(end ? { end } : {}) });
      onDecimals?.(s.decimals);
      const closed = s.candles.filter((c) => c.complete);
      const before = byTime.size;
      for (const c of closed) byTime.set(c.time, { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close });
      if (byTime.size === before || closed.length === 0) break; // no older history
      const earliest = Math.min(...closed.map((c) => c.time));
      if (end !== undefined && earliest >= end) break;
      end = earliest - 1;
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time).slice(-count);
  }

  async function execute(run: BacktestRun) {
    const p = run.params as unknown as BacktestParams;
    await deps.store.updateBacktest(run.id, { status: "loading", progress: 0 });
    const counts: Record<ReplayTf, number> = {
      "5M": p.bars + WARMUP,
      "15M": Math.ceil(p.bars / 3) + WARMUP,
      "1H": Math.ceil(p.bars / 12) + WARMUP + 24 * 21,
      "4H": Math.ceil(p.bars / 48) + WARMUP,
      D: 1900,
    };
    const bars = {} as Record<ReplayTf, Bar[]>;
    let decimals = 5;
    for (const tf of REPLAY_TIMEFRAMES) bars[tf] = await loadHistory(run.apiSymbol, tf, counts[tf], tf === "5M" ? (d) => (decimals = d) : undefined);
    if (bars["5M"].length < MIN_BARS / 2 + WARMUP) throw new Error(`Only ${bars["5M"].length} five-minute bars of history are available for this instrument.`);

    const from = bars["5M"][Math.min(WARMUP, bars["5M"].length - 1)]!.time + SECONDS["5M"];
    await deps.store.updateBacktest(run.id, { status: "running", progress: 0.02 });
    let lastSaved = 0;
    // Synthetics: the family's engine and strategy settings, exactly as live.
    const synth = run.market === "deriv";
    const engineParams = synth ? (Object.fromEntries(REPLAY_TIMEFRAMES.map((tf) => [tf, syntheticEngineParams(p.family ?? null, bars[tf] as EngineBar[], decimals).params])) as Partial<Record<ReplayTf, Partial<EngineParams>>>) : undefined;
    const result = await replay({
      market: run.market,
      bars,
      models: p.models,
      engineParams,
      modelConfig: synth ? syntheticModelConfig(p.family ?? null) : undefined,
      synthetic: synth ? { symbol: run.apiSymbol, family: p.family ?? null } : undefined,
      from,
      rules: { costPrice: p.costPrice },
      progressEvery: 10,
      onProgress: async (done, total) => {
        const frac = 0.02 + 0.96 * (done / total);
        if (frac - lastSaved >= 0.05) {
          lastSaved = frac;
          await deps.store.updateBacktest(run.id, { progress: Math.round(frac * 100) / 100 });
        }
        await new Promise((r) => setImmediate(r));
      },
    });
    const report = buildReport(result, p.models);
    const loaded = Object.fromEntries(REPLAY_TIMEFRAMES.map((tf) => [tf, bars[tf].length]));
    await deps.store.updateBacktest(run.id, {
      status: "done",
      progress: 1,
      periodFrom: from,
      periodTo: result.lastBarAt,
      report,
      trades: result.trades,
      // Kept so the replay shows exactly the bars this run was tested on.
      bars: bars["5M"].map((b) => [b.time, b.open, b.high, b.low, b.close]),
      decimals,
      notes: [...result.notes, `Bars loaded: ${Object.entries(loaded).map(([k, v]) => `${k} ${v}`).join(", ")}.`, `Costs: ${p.costLabel} per trade.`],
      finishedAt: nowS(),
    });
    for (const m of report.byModel) {
      await deps.store.saveValidation({
        actor: run.actor,
        apiSymbol: run.apiSymbol,
        modelId: m.modelId,
        verdict: m.validation.verdict,
        detail: { ...m.validation, periodFrom: from, periodTo: result.lastBarAt, costLabel: p.costLabel, winRate: m.stats.winRate, profitFactor: m.stats.profitFactor, maxDrawdownR: m.stats.maxDrawdownR },
        runId: run.id,
        updatedAt: nowS(),
      });
    }
  }

  async function work() {
    if (working) return;
    working = true;
    try {
      while (queue.length) {
        const id = queue.shift()!;
        const run = await findRun(id);
        if (!run) {
          active.delete(id);
          continue;
        }
        try {
          await execute(run);
        } catch (e) {
          await deps.store.updateBacktest(id, { status: "failed", error: e instanceof Error ? e.message : String(e), finishedAt: nowS() });
        } finally {
          active.delete(id);
        }
      }
    } finally {
      working = false;
    }
  }

  const owners = new Map<string, string>();
  async function findRun(id: string) {
    const actor = owners.get(id);
    return actor ? deps.store.getBacktest(actor, id) : null;
  }

  return {
    async start(actor: string, apiSymbol: string, market: "forex" | "deriv", params: BacktestParams) {
      const run = await deps.store.createBacktest({ actor, apiSymbol, market, params: params as unknown as Record<string, unknown> });
      owners.set(run.id, actor);
      active.add(run.id);
      queue.push(run.id);
      void work();
      return run;
    },
    /** A run left unfinished by a restart is reported as failed rather than spinning forever. */
    async settle(run: BacktestRun): Promise<BacktestRun> {
      if ((run.status === "queued" || run.status === "loading" || run.status === "running") && !active.has(run.id)) {
        const patch = { status: "failed" as const, error: "Interrupted by a server restart. Run it again.", finishedAt: nowS() };
        await deps.store.updateBacktest(run.id, patch);
        return { ...run, ...patch };
      }
      return run;
    },
    position: (id: string) => queue.indexOf(id),
    idle: () => !working && queue.length === 0,
  };
}

export type BacktestService = ReturnType<typeof createBacktestService>;
