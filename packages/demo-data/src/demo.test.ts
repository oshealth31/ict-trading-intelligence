import { describe, expect, it } from "vitest";
import { DERIV_SETUP_STATUSES, FOREX_SETUP_STATUSES } from "@ict/core";
import { ALL_DEMO_DATASETS, demoCandles, demoSetups } from "./index";

describe("demo data labelling", () => {
  it("tags every record in every dataset as demo", () => {
    for (const [name, data] of Object.entries(ALL_DEMO_DATASETS)) {
      const records = Array.isArray(data) ? data : [data];
      expect(records.length, name).toBeGreaterThan(0);
      for (const r of records) expect((r as { provenance: string }).provenance, name).toBe("demo");
    }
  });

  it("tags generated candle series as demo", () => {
    const s = demoCandles({ instrument: "EUR/USD", timeframe: "15M", count: 50, start: 1.08, stepPct: 0.0005, decimals: 5, seed: 1, secondsPerBar: 900 });
    expect(s.provenance).toBe("demo");
    expect(s.candles).toHaveLength(50);
  });
});

describe("demo candles", () => {
  const s = demoCandles({ instrument: "X", timeframe: "1H", count: 300, start: 100, stepPct: 0.003, decimals: 2, seed: 7, secondsPerBar: 3600 });

  it("are internally consistent (high ≥ open/close ≥ low)", () => {
    for (const c of s.candles) {
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
    }
  });

  it("have strictly increasing timestamps at the bar interval", () => {
    for (let i = 1; i < s.candles.length; i++) expect(s.candles[i]!.time - s.candles[i - 1]!.time).toBe(3600);
  });

  it("are deterministic for the same seed", () => {
    const again = demoCandles({ instrument: "X", timeframe: "1H", count: 300, start: 100, stepPct: 0.003, decimals: 2, seed: 7, secondsPerBar: 3600 });
    expect(again.candles).toEqual(s.candles);
  });
});

describe("demo setups follow the status rules", () => {
  it("use only statuses valid for their market", () => {
    for (const s of demoSetups) {
      const allowed: readonly string[] = s.market === "forex" ? FOREX_SETUP_STATUSES : DERIV_SETUP_STATUSES;
      expect(allowed, s.id).toContain(s.status);
    }
  });

  it("never mark a setup confirmed unless every condition passes", () => {
    for (const s of demoSetups.filter((x) => x.status === "Confirmed setup")) {
      expect(s.conditions.every((c) => c.result === "pass"), s.id).toBe(true);
    }
  });

  it("give no entry, stop or direction for No trade", () => {
    for (const s of demoSetups.filter((x) => x.status === "No trade")) {
      expect(s.direction).toBeNull();
      expect(s.entry).toBeNull();
      expect(s.stop).toBeNull();
    }
  });

  it("flag Deriv setups as not statistically validated until backtested", () => {
    for (const s of demoSetups.filter((x) => x.market === "deriv")) expect(s.statisticallyValidated).toBe(false);
  });
});
