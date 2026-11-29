import { describe, expect, it } from "vitest";
import { analyze, multiTimeframe } from "@ict/ict-engine";
import { randomBars } from "../../ict-engine/src/testing";
import { FOREX_SETUP_STATUSES } from "@ict/core";
import { evaluateAll } from "./index";

/**
 * Runs every model on real engine output over many random series and
 * checks the invariants hold on messy, realistic data.
 */
describe("models on real engine output", () => {
  it("produce valid statuses, plans only when warranted, and are deterministic", () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 25; seed++) {
      const m5 = randomBars(seed, 400, 300);
      const h1 = randomBars(seed + 1000, 300, 3600);
      const d1 = randomBars(seed + 2000, 200, 86400);
      const entry = analyze({ bars: m5, timeframe: "5M" });
      const context = analyze({ bars: h1, timeframe: "1H" });
      const mtf = multiTimeframe([analyze({ bars: d1, timeframe: "D" }), context, entry]);
      const run = () => evaluateAll({ market: "forex", entry, entryBars: m5, context, mtf });
      const results = run();
      expect(run()).toEqual(results);
      for (const r of results) {
        seen.add(r.status);
        expect(FOREX_SETUP_STATUSES).toContain(r.status);
        if (r.status === "No trade") expect(r.plan).toBeNull();
        if (r.plan) {
          const { entry: e, stop, direction } = r.plan;
          expect(direction === "bullish" ? stop < e.refined : stop > e.refined, r.modelId).toBe(true);
          for (const tp of r.plan.targets) expect(direction === "bullish" ? tp.price > e.refined : tp.price < e.refined, r.modelId).toBe(true);
        }
      }
    }
    // Realistic data should exercise more than one status.
    expect(seen.size).toBeGreaterThan(2);
  }, 30_000);
});
