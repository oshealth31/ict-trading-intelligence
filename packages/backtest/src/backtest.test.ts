import { describe, expect, it } from "vitest";
import { randomBars } from "@ict/ict-engine/testing-entry";
import type { Bar } from "@ict/ict-engine";
import { MODELS } from "@ict/ict-models";
import { buildReport, DEFAULT_RULES, replay, sessionOf, stats, stepTrade, utcBlock, validate, type ReplayTf, type SimTrade } from "./index";

function aggregate(bars: Bar[], seconds: number): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = b.time - (b.time % seconds);
    const last = out.at(-1);
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else out.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  return out;
}

/** Consistent multi-timeframe history: daily history before, then 5M bars aggregated upwards. */
function dataset(seed: number, days: number) {
  const start = Math.floor(1_790_000_000 / 86400) * 86400;
  const m5 = randomBars(seed, days * 288, 300, start);
  const prior = randomBars(seed + 1, 400, 86400, start - 400 * 86400);
  const scale = m5[0]!.open / prior.at(-1)!.close;
  const priorScaled = prior.map((b) => ({ time: b.time, open: b.open * scale, high: b.high * scale, low: b.low * scale, close: b.close * scale }));
  // Drop the last 5M group if incomplete so every higher bar is closed.
  const bars: Record<ReplayTf, Bar[]> = {
    "5M": m5,
    "15M": aggregate(m5, 900),
    "1H": aggregate(m5, 3600),
    "4H": aggregate(m5, 14400),
    D: [...priorScaled, ...aggregate(m5, 86400)],
  };
  return bars;
}

const ALL = MODELS.map((m) => m.id);

describe("statistics", () => {
  it("computes win rate, expectancy, profit factor, drawdown and streaks in R", () => {
    const s = stats([1, 2, -1, -1, -1, 3, -1].map((r, i) => ({ time: i, r })));
    expect(s).toMatchObject({ trades: 7, wins: 3, losses: 4, winRate: 0.4286, expectancyR: 0.286, totalR: 2, profitFactor: 1.5, maxDrawdownR: 3, maxConsecutiveLosses: 3 });
    expect(s.expectancyCi95![0]).toBeLessThan(0);
    expect(stats([])).toMatchObject({ trades: 0, winRate: null, expectancyR: null, profitFactor: null });
  });

  it("only validates with 30+ trades, a positive CI lower bound and a positive hold-out", () => {
    expect(validate([{ time: 1, r: 2 }]).verdict).toBe("insufficient");
    const steady = Array.from({ length: 40 }, (_, i) => ({ time: i, r: i % 3 === 0 ? -1 : 1.5 }));
    expect(validate(steady).verdict).toBe("validated");
    const noisy = Array.from({ length: 40 }, (_, i) => ({ time: i, r: i % 2 ? 2.2 : -2 }));
    expect(validate(noisy).verdict).toBe("inconclusive");
    const decaying = Array.from({ length: 40 }, (_, i) => ({ time: i, r: i < 28 ? (i % 4 === 0 ? -1 : 2) : -1 }));
    expect(validate(decaying)).toMatchObject({ verdict: "inconclusive" });
    expect(validate(decaying).outOfSampleExpectancyR).toBeLessThan(0);
    expect(validate(Array.from({ length: 30 }, (_, i) => ({ time: i, r: -0.2 }))).verdict).toBe("negative");
  });
});

describe("trade simulation", () => {
  const base: SimTrade = { id: "x", modelId: "m", setupKey: "k", direction: "bullish", decidedAt: 0, filledAt: null, exitAt: null, entry: 100, stop: 99, target: 102, plannedRR: 2, exit: null, outcome: "open", r: null, barsHeld: 0, session: null };
  const bar = (time: number, low: number, high: number, close = (low + high) / 2): Bar => ({ time, open: close, high, low, close });
  const rules = { ...DEFAULT_RULES, sessions: "utc-blocks" as const };

  it("fills a limit at the entry, then reaches the target", () => {
    let t = stepTrade(base, bar(0, 99.5, 100.5), 300, rules, 0);
    expect(t.filledAt).toBe(0);
    expect(t.outcome).toBe("open");
    t = stepTrade(t, bar(300, 100.2, 102.1), 300, rules, 0);
    expect(t).toMatchObject({ outcome: "target", exit: 102, r: 2, exitAt: 600 });
  });

  it("assumes the stop first when stop and target are both in one bar, and on the fill bar", () => {
    const filled = stepTrade(base, bar(0, 99.8, 100.4), 300, rules, 0);
    expect(stepTrade(filled, bar(300, 98.9, 102.5), 300, rules, 0)).toMatchObject({ outcome: "stop", r: -1 });
    expect(stepTrade(base, bar(0, 98.5, 100.5), 300, rules, 0)).toMatchObject({ outcome: "stop", r: -1 });
    // The target is never credited on the fill bar.
    expect(stepTrade(base, bar(0, 99.5, 102.5), 300, rules, 0)).toMatchObject({ outcome: "open" });
  });

  it("marks missed, expired and time exits, and charges costs", () => {
    expect(stepTrade(base, bar(0, 100.5, 102.2), 300, rules, 0).outcome).toBe("missed");
    expect(stepTrade(base, bar(0, 100.5, 101), 300, rules, DEFAULT_RULES.maxPendingBars - 1).outcome).toBe("expired");
    const filled = { ...stepTrade(base, bar(0, 99.8, 100.4), 300, rules, 0), barsHeld: DEFAULT_RULES.maxHoldBars - 1 };
    expect(stepTrade(filled, bar(300, 100.4, 100.8, 100.5), 300, rules, 0)).toMatchObject({ outcome: "time", r: 0.5 });
    const costly = stepTrade(stepTrade(base, bar(0, 99.8, 100.4), 300, { ...rules, costPrice: 0.1 }, 0), bar(300, 100.2, 102.1), 300, { ...rules, costPrice: 0.1 }, 0);
    expect(costly.r).toBe(1.9);
  });

  it("labels sessions", () => {
    expect(sessionOf(Date.parse("2027-01-12T14:00:00Z") / 1000)).toBe("London + New York");
    expect(sessionOf(Date.parse("2027-01-12T02:00:00Z") / 1000)).toBe("Asian");
    expect(sessionOf(Date.parse("2027-01-12T22:00:00Z") / 1000)).toBe("Off-session");
    expect(utcBlock(Date.parse("2027-01-12T09:30:00Z") / 1000)).toBe("UTC 08–12");
  });
});

describe("replay", { timeout: 120_000 }, () => {
  const data = dataset(11, 8);

  it("never uses future bars: decisions before a cut-off are identical with or without later data", async () => {
    const full = await replay({ market: "deriv", bars: data, models: ALL });
    expect(full.trades.length).toBeGreaterThan(0);
    const cut = data["5M"][Math.floor(data["5M"].length * 0.6)]!.time;
    const truncated: Record<ReplayTf, Bar[]> = Object.fromEntries(
      Object.entries(data).map(([tf, bars]) => [tf, bars.filter((b) => b.time + ({ "5M": 300, "15M": 900, "1H": 3600, "4H": 14400, D: 86400 } as Record<string, number>)[tf]! <= cut)]),
    ) as Record<ReplayTf, Bar[]>;
    const part = await replay({ market: "deriv", bars: truncated, models: ALL });
    const key = (t: SimTrade) => `${t.modelId}|${t.decidedAt}|${t.entry}|${t.stop}|${t.target}`;
    const before = full.trades.filter((t) => t.decidedAt <= cut).map(key);
    expect(part.trades.map(key)).toEqual(before);
    // Trades that finished before the cut-off finished the same way.
    const finishedFull = full.trades.filter((t) => t.exitAt !== null && t.exitAt <= cut).map((t) => `${key(t)}|${t.outcome}|${t.r}`);
    const finishedPart = part.trades.filter((t) => t.exitAt !== null && t.exitAt <= cut).map((t) => `${key(t)}|${t.outcome}|${t.r}`);
    expect(finishedPart).toEqual(finishedFull);
  });

  it("fills only after the decision and reports by model, session and direction", async () => {
    const r = await replay({ market: "forex", bars: data, models: ALL, rules: { costPrice: 0 } });
    for (const t of r.trades) {
      if (t.filledAt !== null) expect(t.filledAt).toBeGreaterThanOrEqual(t.decidedAt);
      if (t.exitAt !== null) expect(t.exitAt).toBeGreaterThan(t.decidedAt);
    }
    const rep = buildReport(r, ALL);
    expect(rep.byModel).toHaveLength(7);
    expect(rep.overall.trades).toBe(rep.outcomes.target + rep.outcomes.stop + rep.outcomes.time);
    expect(rep.equity.length).toBe(rep.overall.trades);
    expect(rep.byModel.every((m) => m.validation.verdict === "insufficient" || m.stats.trades >= 30)).toBe(true);
  });

  it("reports progress and respects the decision window", async () => {
    const seen: number[] = [];
    const from = data["5M"][1500]!.time;
    const r = await replay({ market: "deriv", bars: data, models: ["sweep-mss"], from, onProgress: (d) => void seen.push(d), progressEvery: 500 });
    expect(seen.at(-1)).toBe(data["5M"].length);
    expect(r.trades.every((t) => t.decidedAt >= from)).toBe(true);
  });
});
