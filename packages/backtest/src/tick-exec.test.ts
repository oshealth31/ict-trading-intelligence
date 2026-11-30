import { describe, expect, it } from "vitest";
import { buildTickReport, chooseMultiplier, simulateOnTicks, volatilityAt, type ContractTerms } from "./tick-exec";
import type { Decision } from "./replay";

const T0 = 1_800_000_000;
const terms: ContractTerms = { multipliers: [50, 100, 200, 300, 500], commissionRate: 0.00029, stopOutFraction: 1 };
const both = { MULTUP: terms, MULTDOWN: terms };

/** One tick per second following the given price path (linear between points). */
function path(points: Array<[number, number]>) {
  const epochs: number[] = [];
  const quotes: number[] = [];
  for (let k = 1; k < points.length; k++) {
    const [t0, p0] = points[k - 1]!;
    const [t1, p1] = points[k]!;
    for (let t = t0; t < t1; t++) {
      epochs.push(T0 + t);
      quotes.push(p0 + ((p1 - p0) * (t - t0)) / (t1 - t0));
    }
  }
  const [tl, pl] = points.at(-1)!;
  epochs.push(T0 + tl);
  quotes.push(pl);
  return { epochs, quotes };
}

const long = (over: Partial<Decision> = {}): Decision => ({ id: "d1", modelId: "m", setupKey: "k1", direction: "bullish", decidedAt: T0 + 3600, entry: 1000, stop: 998, target: 1006, plannedRR: 3, ...over });

describe("tick execution of a multiplier contract (Deriv Stage G)", () => {
  it("chooses the multiplier like live sizing (sudden-move buffer)", () => {
    expect(chooseMultiplier(0.002, terms, 0.8)!.multiplier).toBe(300);
    expect(chooseMultiplier(0.002, terms, 0.5)!.multiplier).toBe(200);
    expect(chooseMultiplier(0.02, terms, 0.5)).toBeNull();
  });

  it("opens at the first tick reaching the entry and takes profit at the target amount, after commission", () => {
    const ticks = path([[0, 1001], [3600, 1001], [3700, 1000], [3800, 1007]]);
    const [t] = simulateOnTicks([long()], ticks, both);
    expect(t!.outcome).toBe("target");
    expect(t!.fillPrice).toBeCloseTo(1000, 6);
    expect(t!.multiplier).toBe(300);
    // Planned 1:3 becomes less than 3R after commission.
    expect(t!.r).toBeGreaterThan(2.3);
    expect(t!.r).toBeLessThan(3);
    expect(t!.commissionR).toBeGreaterThan(0.1);
  });

  it("stops at −1R on a smooth move, and shows the real loss when a spike jumps the stop", () => {
    const smooth = simulateOnTicks([long()], path([[0, 1001], [3601, 1000], [3700, 990]]), both)[0]!;
    expect(smooth.outcome).toBe("stop");
    expect(smooth.r).toBeCloseTo(-1, 1);
    // One tick from 1000 straight to 997: the stop at 998 is jumped.
    const spike = { epochs: [T0 + 3000, T0 + 3601, T0 + 3602, T0 + 3603], quotes: [1001, 1000, 997, 997] };
    const s = simulateOnTicks([long()], spike, both)[0]!;
    expect(s.outcome).toBe("stop");
    expect(s.r).toBeLessThan(-1.3);
    expect(s.slippageR).toBeGreaterThan(0.3);
    // A bigger jump (to 996) would lose more than the stake: Deriv's stop out caps it at the full stake.
    const big = simulateOnTicks([long()], { epochs: spike.epochs, quotes: [1001, 1000, 996, 996] }, both)[0]!;
    expect(big.outcome).toBe("stop-out");
    expect(big.r).toBeCloseTo(-big.stakeR!, 2);
  });

  it("never loses more than the stake (stop out)", () => {
    const crash = { epochs: [T0 + 3000, T0 + 3601, T0 + 3602], quotes: [1001, 1000, 900] };
    const s = simulateOnTicks([long()], crash, both)[0]!;
    expect(s.outcome).toBe("stop-out");
    expect(s.r).toBeCloseTo(-s.stakeR!, 2);
  });

  it("marks missed, expired and no-contract setups, and keeps one position per strategy", () => {
    const missed = simulateOnTicks([long()], path([[0, 1001], [3700, 1008]]), both)[0]!;
    expect(missed.outcome).toBe("missed");
    const expired = simulateOnTicks([long()], path([[0, 1001], [3600 + 4 * 3600, 1001.5]]), both)[0]!;
    expect(expired.outcome).toBe("expired");
    expect(simulateOnTicks([long({ stop: 980 })], path([[0, 1001], [9000, 1001]]), { MULTUP: { ...terms, multipliers: [500] }, MULTDOWN: null })[0]!.outcome).toBe("no-contract");
    const two = simulateOnTicks([long(), long({ id: "d2", setupKey: "k2", decidedAt: T0 + 3900 })], path([[0, 1001], [3700, 1000], [9000, 1001]]), both);
    expect(two.map((t) => t.outcome)).toEqual(["open", "skipped"]);
  });

  it("measures volatility only from ticks before the decision", () => {
    const calm = path([[0, 1000], [7200, 1000.5]]);
    const v1 = volatilityAt(calm, T0 + 3600)!;
    // A wild tick after the decision changes nothing.
    const wild = { epochs: [...calm.epochs, T0 + 7201], quotes: [...calm.quotes, 2000] };
    expect(volatilityAt(wild, T0 + 3600)).toBe(v1);
  });

  it("reports results by volatility regime and contract costs", () => {
    const decisions: Decision[] = [];
    const epochs: number[] = [];
    const quotes: number[] = [];
    let p = 1000;
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let s = 0; s < 3 * 86400; s += 2) {
      const vol = s < 86400 ? 0.2 : s < 2 * 86400 ? 0.6 : 1.5;
      p += (rnd() - 0.5) * vol;
      epochs.push(T0 + s);
      quotes.push(p);
    }
    for (let k = 1; k < 70; k++) {
      const t = T0 + k * 3600;
      const i = epochs.findIndex((e) => e >= t);
      const q = quotes[i]!;
      decisions.push({ id: `d${k}`, modelId: k % 2 ? "a" : "b", setupKey: `k${k}`, direction: k % 3 ? "bullish" : "bearish", decidedAt: t, entry: q, stop: k % 3 ? q - 2 : q + 2, target: k % 3 ? q + 6 : q - 6, plannedRR: 3 });
    }
    const trades = simulateOnTicks(decisions, { epochs, quotes }, both);
    const report = buildTickReport(trades, ["a", "b"], { a: "A", b: "B" }, { a: 35, b: 34 });
    expect(report.execution).toBe("ticks");
    expect(report.byRegime.map((g) => g.key)).toEqual(["low", "normal", "high"]);
    expect(report.contract.avgCommissionR).toBeGreaterThan(0);
    expect(report.byModel.map((m) => m.modelName)).toEqual(["A", "B"]);
    expect(report.regimeThresholds!.low).toBeLessThan(report.regimeThresholds!.high);
  });
});
