import { describe, expect, it } from "vitest";
import { maxStopFraction, multiplierPnl, sizeMultiplier, syntheticRiskBudget } from "./multipliers";

/**
 * Reference numbers are Deriv's own proposal answers from 30 Nov 2026
 * (public, read-only quote): Volatility 75, MULTUP, stake 10, ×100,
 * spot 42088.6518, commission 0.29 → stop loss −3 at 41974.6378, stop out
 * −10 at 41680.0172, take profit +6 at 42353.4358. Boom 1000, MULTDOWN,
 * stake 10, ×100, spot 15747.089, commission 0.09 → stop loss −3 at 15792.866.
 */
describe("multiplier P/L matches Deriv's quotes", () => {
  const v75 = { direction: "long" as const, stake: 10, multiplier: 100, entry: 42088.6518, commission: 0.29 };
  it("stop loss, stop out and take profit on Volatility 75", () => {
    expect(multiplierPnl({ ...v75, price: 41974.6378 })).toBe(-3);
    expect(multiplierPnl({ ...v75, price: 41680.0172 })).toBe(-10);
    expect(multiplierPnl({ ...v75, price: 42353.4358 })).toBe(6);
  });
  it("stop loss on a Boom 1000 Down contract", () => {
    expect(multiplierPnl({ direction: "short", stake: 10, multiplier: 100, entry: 15747.089, price: 15792.866, commission: 0.09 })).toBe(-3);
  });
  it("never loses more than the stake, even on a huge spike", () => {
    expect(multiplierPnl({ direction: "short", stake: 10, multiplier: 100, entry: 15747.089, price: 17000, commission: 0.09 })).toBe(-10);
  });
});

describe("sizing a multiplier contract", () => {
  const spec = { multipliers: [50, 100, 200, 300, 500], minStake: 1, maxStake: 500 };
  const base = { direction: "long" as const, entry: 42088.6518, stop: 41974.6378, target: 42353.4358, riskAmount: 3, maxWorstCase: 200, spec, costs: { commissionRate: 0.00029, stopOutFraction: 1 }, maxStopFraction: 0.8 };

  it("reproduces Deriv's own example: ×100 with a 3.00 stop gives a 10.00 stake", () => {
    const r = sizeMultiplier(base);
    const x100 = r.options.find((o) => o.multiplier === 100)!;
    expect(x100).toMatchObject({ stake: 10, commission: 0.29, stopLossAmount: 3, takeProfitAmount: 6, worstCase: 10 });
    expect(r.contractType).toBe("MULTUP");
  });

  it("picks the highest multiplier that keeps the stop inside the buffer (smallest worst case)", () => {
    const r = sizeMultiplier(base);
    expect(r.chosen!.multiplier).toBe(200); // ×300 puts the stop 90% of the way to the stop out
    expect(r.options.find((o) => o.multiplier === 300)!.reason).toMatch(/sudden-move buffer|stop out/);
    expect(r.notes.join(" ")).toMatch(/full stake/);
  });

  it("uses a tighter buffer on spike indices", () => {
    const r = sizeMultiplier({ ...base, maxStopFraction: maxStopFraction("boom-crash") });
    expect(r.chosen!.stopFraction).toBeLessThanOrEqual(0.5);
    expect(maxStopFraction("volatility")).toBe(0.8);
  });

  it("refuses when nothing fits (stake limits or worst-case cap)", () => {
    const tiny = sizeMultiplier({ ...base, riskAmount: 0.05 });
    expect(tiny.chosen).toBeNull();
    expect(tiny.options.every((o) => !o.ok)).toBe(true);
    const capped = sizeMultiplier({ ...base, maxWorstCase: 4 });
    expect(capped.chosen).toBeNull();
    expect(capped.notes[0]).toMatch(/no trade/);
  });

  it("checks the stop is on the right side", () => {
    expect(() => sizeMultiplier({ ...base, stop: 42200 })).toThrow(/below the entry/);
  });

  it("keeps the worst case inside the per-trade cap on spike indices", () => {
    expect(syntheticRiskBudget({ balance: 1000, riskPct: 1, maxRiskPct: 2, family: "volatility" })).toEqual({ riskAmount: 10, maxWorstCase: 20 });
    expect(syntheticRiskBudget({ balance: 1000, riskPct: 2, maxRiskPct: 2, family: "boom-crash" })).toEqual({ riskAmount: 10, maxWorstCase: 20 });
  });
});
