import { ALL_MODELS } from "@ict/ict-models";
import { equityCurve, groupStats, stats, validate, type Stats, type Validation } from "./metrics";
import type { ReplayResult } from "./replay";
import type { Outcome, SimTrade } from "./simulate";

export interface ModelReport {
  modelId: string;
  modelName: string;
  confirmedSetups: number;
  stats: Stats;
  validation: Validation;
}

export interface BacktestReport {
  overall: Stats;
  outcomes: Record<Outcome, number>;
  byModel: ModelReport[];
  bySession: Array<{ key: string; stats: Stats }>;
  byDirection: Array<{ key: string; stats: Stats }>;
  equity: Array<{ time: number; equityR: number }>;
  /** Average bars held for filled trades. */
  avgBarsHeld: number | null;
}

const closed = (t: SimTrade) => t.r !== null && (t.outcome === "target" || t.outcome === "stop" || t.outcome === "time");

export function buildReport(result: ReplayResult, modelIds: string[]): BacktestReport {
  const done = result.trades.filter(closed).map((t) => ({ ...t, time: t.exitAt!, r: t.r! }));
  const outcomes = { target: 0, stop: 0, time: 0, expired: 0, missed: 0, open: 0 } as Record<Outcome, number>;
  for (const t of result.trades) outcomes[t.outcome]++;
  return {
    overall: stats(done),
    outcomes,
    byModel: modelIds.map((id) => {
      const mine = done.filter((t) => t.modelId === id);
      return { modelId: id, modelName: ALL_MODELS.find((m) => m.id === id)?.name ?? id, confirmedSetups: result.confirmedSetups[id] ?? 0, stats: stats(mine), validation: validate(mine) };
    }),
    bySession: groupStats(done, (t) => t.session),
    byDirection: groupStats(done, (t) => (t.direction === "bullish" ? "Long" : "Short")),
    equity: equityCurve(done),
    avgBarsHeld: done.length ? Math.round((done.reduce((s, t) => s + t.barsHeld, 0) / done.length) * 10) / 10 : null,
  };
}
