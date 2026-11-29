import { describe, expect, it } from "vitest";
import { analyze } from "./analyze";
import { atrSeries } from "./indicators";
import { fvgDetections } from "./fvg";
import { keyLevels, tradingDay } from "./levels";
import { liquidityDetections } from "./liquidity";
import { multiTimeframe } from "./mtf";
import { cisdDetections, structureDetections } from "./structure";
import { findSwings } from "./swings";
import { barsFrom } from "./testing";
import { DEFAULT_PARAMS, stateAt, type EngineParams } from "./types";

const P: EngineParams = { ...DEFAULT_PARAMS, atrPeriod: 2, swingStrength: 1, fvgMinAtr: 0, cisdMinRunAtr: 0 };

describe("swings", () => {
  it("finds fractal swings and confirms them n bars later", () => {
    const bars = barsFrom([
      [10, 11, 9, 10],
      [10, 13, 10, 12], // swing high (13)
      [12, 12.5, 8, 9], // swing low (8)
      [9, 11, 9, 10.5],
      [10.5, 10.8, 9.5, 10],
    ]);
    const s = findSwings(bars, 1);
    expect(s.map((x) => [x.kind, x.price, x.index, x.confirmIndex])).toEqual([
      ["high", 13, 1, 2],
      ["low", 8, 2, 3],
    ]);
  });

  it("treats a flat top as one swing at its first bar", () => {
    const bars = barsFrom([
      [10, 11, 9, 10],
      [10, 12, 10, 11],
      [11, 12, 10, 11],
      [11, 11, 9, 10],
    ]);
    expect(findSwings(bars, 1).filter((s) => s.kind === "high").map((s) => s.index)).toEqual([1]);
  });
});

describe("market structure", () => {
  // Up to 13, pull back to 10, close above 13 (BOS up); pull back below the
  // higher low (MSS down).
  const bars = barsFrom([
    [10, 11, 9.5, 10.5],
    [10.5, 13, 10.4, 12.5], // swing high 13 (i=1)
    [12.5, 12.6, 10, 10.5], // swing low 10 (i=2)
    [10.5, 12, 10.3, 11.8],
    [11.8, 14, 11.7, 13.6], // closes above 13 → BOS bullish
    [13.6, 15, 13.5, 14.8], // swing high 15 (i=5)
    [14.8, 14.9, 12.5, 12.8], // swing low 12.5 (i=6)
    [12.8, 13.5, 12.7, 13.2],
    [13.2, 13.3, 11.5, 11.8], // closes below 12.5 → MSS bearish
  ]);
  const atr = atrSeries(bars, 2);
  const res = structureDetections(bars, findSwings(bars, 1), atr, "1H", P);

  it("labels a close above the last swing high a BOS, then a close below the protected low an MSS", () => {
    expect(res.detections.map((d) => [d.concept, d.direction, d.low, d.confirmedAt - bars[0]!.time])).toEqual([
      ["bos", "bullish", 13, 4 * 3600],
      ["mss", "bearish", 12.5, 8 * 3600],
    ]);
    expect(res.trend).toBe("bearish");
  });

  it("requires a close, not a wick", () => {
    const wickOnly = barsFrom([
      [10, 11, 9.5, 10.5],
      [10.5, 13, 10.4, 12.5],
      [12.5, 12.6, 10, 10.5],
      [10.5, 13.4, 10.3, 12.9], // wick above 13, close below
    ]);
    const r = structureDetections(wickOnly, findSwings(wickOnly, 1), atrSeries(wickOnly, 2), "1H", P);
    expect(r.detections).toEqual([]);
  });
});

describe("fair value gaps", () => {
  const bars = barsFrom([
    [10, 10.5, 9.5, 10.2],
    [10.2, 12, 10.1, 11.9], // displacement
    [11.9, 12.4, 11, 12.2], // low 11 > high 10.5 → bullish FVG 10.5–11
    [12.2, 12.3, 10.9, 11.2], // taps (low 10.9 ≤ 11)
    [11.2, 11.3, 10.7, 10.9], // reaches CE 10.75
    [10.9, 11, 10.4, 10.6], // fills (low ≤ 10.5)
    [10.6, 10.7, 10.1, 10.2], // closes below 10.5 → inverted
  ]);
  const f = fvgDetections(bars, atrSeries(bars, 2), "1H", P).find((d) => d.concept === "fvg")!;

  it("detects the gap between candle 1 and candle 3 with its CE", () => {
    expect([f.direction, f.low, f.high, f.tags.ce]).toEqual(["bullish", 10.5, 11, 10.75]);
    expect(f.confirmedAt).toBe(bars[2]!.time);
  });

  it("stamps each mitigation step with the bar that caused it", () => {
    expect(f.states.map((s) => [s.state, (s.at - bars[0]!.time) / 3600])).toEqual([
      ["open", 2],
      ["tapped", 3],
      ["ce", 4],
      ["filled", 5],
      ["inverted", 6],
    ]);
    expect(stateAt(f, bars[4]!.time)).toBe("ce");
  });

  it("ignores gaps smaller than the ATR threshold", () => {
    const strict = fvgDetections(bars, atrSeries(bars, 2), "1H", { ...P, fvgMinAtr: 5 });
    expect(strict.filter((d) => d.concept === "fvg")).toEqual([]);
  });
});

describe("liquidity sweeps", () => {
  const base: Array<[number, number, number, number]> = [
    [10, 11, 9.5, 10.5],
    [10.5, 13, 10.4, 12.5], // swing high 13, confirmed at i=2
    [12.5, 12.6, 10, 10.5],
  ];

  it("records a sweep when a wick passes the level and the candle closes back inside", () => {
    const bars = barsFrom([...base, [10.5, 13.5, 10.4, 12.8]]);
    const out = liquidityDetections(bars, findSwings(bars, 1), atrSeries(bars, 2), [], "1H", P);
    const sw = out.find((d) => d.concept === "liquidity-sweep")!;
    expect(sw.direction).toBe("bearish");
    expect(sw.tags.side).toBe("buy-side");
    expect(sw.explanation).toMatch(/not a confirmed reversal/);
  });

  it("calls it taken, not swept, when price closes beyond and stays", () => {
    const bars = barsFrom([...base, [10.5, 13.5, 10.4, 13.3], [13.3, 14, 13.2, 13.8]]);
    const out = liquidityDetections(bars, findSwings(bars, 1), atrSeries(bars, 2), [], "1H", P);
    expect(out.find((d) => d.concept === "liquidity-sweep")).toBeUndefined();
    const pool = out.find((d) => d.concept === "swing-high" && d.high === 13)!;
    expect(pool.states.at(-1)!.state).toBe("taken");
  });

  it("allows one extra bar to close back inside", () => {
    const bars = barsFrom([...base, [10.5, 13.5, 10.4, 13.2], [13.2, 13.3, 12, 12.4]]);
    const out = liquidityDetections(bars, findSwings(bars, 1), atrSeries(bars, 2), [], "1H", P);
    expect(out.find((d) => d.concept === "liquidity-sweep")).toBeDefined();
  });

  it("finds equal highs within the ATR tolerance", () => {
    const bars = barsFrom([
      [10, 11, 9.5, 10.5],
      [10.5, 13, 10.4, 12.5],
      [12.5, 12.6, 10, 10.5],
      [10.5, 13.01, 10.4, 12],
      [12, 12.2, 10.6, 11],
    ]);
    const out = liquidityDetections(bars, findSwings(bars, 1), atrSeries(bars, 2), [], "1H", { ...P, equalTolAtr: 0.1 });
    const eq = out.find((d) => d.concept === "equal-highs")!;
    expect([eq.low, eq.high]).toEqual([13, 13.01]);
  });
});

describe("change in state of delivery", () => {
  it("fires when a close passes the open of the opposing run", () => {
    const bars = barsFrom([
      [12, 12.1, 11.4, 11.5], // bearish run starts (open 12)
      [11.5, 11.6, 10.9, 11],
      [11, 11.1, 10.4, 10.5],
      [10.5, 12.3, 10.4, 12.2], // closes above 12 → bullish CISD
    ]);
    const c = cisdDetections(bars, atrSeries(bars, 2), "1H", P);
    expect(c.map((d) => [d.direction, d.low])).toEqual([["bullish", 12]]);
  });
});

describe("key levels", () => {
  it("starts the Forex day at 17:00 New York, with daylight saving", () => {
    // 2026-07-15 20:59 UTC = 16:59 EDT (same day); 21:00 UTC = 17:00 EDT (next day).
    const a = Date.UTC(2026, 6, 15, 20, 59) / 1000;
    const b = Date.UTC(2026, 6, 15, 21, 0) / 1000;
    expect(tradingDay(b, "forex-ny-17") - tradingDay(a, "forex-ny-17")).toBe(1);
    // In January 17:00 EST = 22:00 UTC.
    const c = Date.UTC(2026, 0, 15, 21, 30) / 1000;
    const d = Date.UTC(2026, 0, 15, 22, 0) / 1000;
    expect(tradingDay(d, "forex-ny-17") - tradingDay(c, "forex-ny-17")).toBe(1);
  });

  it("confirms the previous day high/low at the first bar of the new day", () => {
    const start = Date.UTC(2026, 6, 14, 21, 0) / 1000; // 17:00 EDT
    const rows: Array<[number, number, number, number]> = Array.from({ length: 30 }, (_, i) => [100 + i, 101 + i + (i === 5 ? 30 : 0), 99 + i, 100.5 + i]);
    const bars = barsFrom(rows, start, 3600);
    const lv = keyLevels(bars, "forex-ny-17", 3600);
    const pdh = lv.find((d) => d.concept === "pdh")!;
    expect(pdh.high).toBe(136); // bar 5: 101 + 5 + 30
    expect(pdh.confirmedAt).toBe(start + 24 * 3600);
  });
});

describe("analyze()", () => {
  const bars = barsFrom([
    [10, 11, 9.5, 10.5],
    [10.5, 13, 10.4, 12.5],
    [12.5, 12.6, 10, 10.5],
    [10.5, 12, 10.3, 11.8],
    [11.8, 14, 11.7, 13.6],
    [13.6, 15, 13.5, 14.8],
    [14.8, 14.9, 12.5, 12.8],
    [12.8, 14.6, 12.7, 14.4],
  ]);
  const a = analyze({ bars, timeframe: "1H", params: { atrPeriod: 2, swingStrength: 1, fvgMinAtr: 0 } });

  it("reports trend, dealing range and premium/discount", () => {
    expect(a.trend).toBe("bullish");
    expect(a.dealingRange).toMatchObject({ high: 15, low: 12.5, equilibrium: 13.75, zone: "premium", legDirection: "bearish" });
  });

  it("flags price outside the dealing range instead of a % beyond 0–100", () => {
    const broken = analyze({ bars: [...bars, { time: bars.at(-1)!.time + 3600, open: 14.4, high: 14.5, low: 11.9, close: 12 }], timeframe: "1H", params: { atrPeriod: 2, swingStrength: 1, fvgMinAtr: 0 } });
    expect(broken.dealingRange?.outside).toBe("below");
    expect(broken.dealingRange?.explanation).toMatch(/below the range/);
  });

  it("derives an order block from the break", () => {
    const ob = a.detections.find((d) => d.concept === "order-block");
    expect(ob?.direction).toBe("bullish");
  });

  it("is deterministic", () => {
    expect(analyze({ bars, timeframe: "1H", params: { atrPeriod: 2, swingStrength: 1, fvgMinAtr: 0 } })).toEqual(a);
  });
});

describe("multi-timeframe", () => {
  it("needs weighted agreement for a higher-timeframe bias", () => {
    const mk = (tf: string, trend: "bullish" | "bearish" | null) =>
      ({ timeframe: tf, trend, lastStructure: trend ? { concept: "bos", direction: trend, low: 1, high: 1, confirmedAt: 1 } : null, dealingRange: null, liquidityTargets: { above: null, below: null } }) as never;
    const agree = multiTimeframe([mk("M", "bullish"), mk("W", "bullish"), mk("D", "bullish"), mk("4H", "bullish"), mk("1H", "bullish")]);
    expect([agree.htfBias, agree.alignmentScore, agree.aligned]).toEqual(["bullish", 100, true]);
    const split = multiTimeframe([mk("M", "bearish"), mk("W", "bullish"), mk("D", "bearish"), mk("4H", "bullish"), mk("1H", "bullish")]);
    expect(split.htfBias).toBe("neutral"); // (-1 + 2 - 3) / 6 = 33% < 50%
    expect(split.steps[0]!.status).toBe("fail");
    expect(split.steps.slice(4).every((s) => s.status === "later")).toBe(true);
  });
});
