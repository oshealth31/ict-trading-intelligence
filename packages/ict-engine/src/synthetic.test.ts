import { describe, expect, it } from "vitest";
import { analyze } from "./analyze";
import { medianRangeSeries, suddenMoveTimes } from "./indicators";
import { priceStep, syntheticEngineParams } from "./synthetic";
import type { Bar } from "./types";

/** Gentle zigzag with one huge up-spike bar at index 60 (like Boom). */
function boomBars(): Bar[] {
  const bars: Bar[] = [];
  let p = 1000;
  for (let i = 0; i < 120; i++) {
    const drift = i % 10 < 5 ? -0.3 : 0.25;
    const open = p;
    let close = p + drift;
    if (i === 60) close = p + 25;
    bars.push({ time: 1_800_000_000 + i * 60, open, close, high: Math.max(open, close) + 0.2, low: Math.min(open, close) - 0.2 });
    p = close;
  }
  return bars;
}

describe("synthetic engine settings (Deriv Stage D)", () => {
  it("finds the spike bar using earlier bars only", () => {
    const bars = boomBars();
    expect([...suddenMoveTimes(bars, 6)]).toEqual([bars[60]!.time]);
    // A prefix that ends before the spike knows nothing about it.
    expect(suddenMoveTimes(bars.slice(0, 60), 6).size).toBe(0);
  });

  it("measures volatility with the median so a spike barely moves it", () => {
    const bars = boomBars();
    const med = medianRangeSeries(bars, 42);
    expect(med[61]! / med[59]!).toBeLessThan(1.2);
  });

  it("tags patterns created by the spike and explains why", () => {
    const bars = boomBars();
    const { params } = syntheticEngineParams("boom-crash", bars, 3);
    const a = analyze({ bars, timeframe: "1M", params });
    const driven = a.detections.filter((d) => d.tags.spikeDriven);
    expect(driven.length).toBeGreaterThan(0);
    expect(driven.every((d) => d.explanation.includes("sudden move"))).toBe(true);
    expect(driven.some((d) => d.concept === "displacement" || d.concept === "fvg")).toBe(true);
    // Without synthetic settings nothing is tagged.
    expect(analyze({ bars, timeframe: "1M" }).detections.some((d) => d.tags.spikeDriven)).toBe(false);
  });

  it("keeps the no-look-ahead property with spike tagging on", () => {
    const bars = boomBars();
    const { params } = syntheticEngineParams("boom-crash", bars, 3);
    const full = analyze({ bars, timeframe: "1M", params });
    const cut = 90;
    const prefix = analyze({ bars: bars.slice(0, cut), timeframe: "1M", params });
    const t = bars[cut - 1]!.time;
    const key = (d: { id: string; tags: Record<string, unknown> }) => `${d.id}:${!!d.tags.spikeDriven}`;
    expect(prefix.detections.map(key)).toEqual(full.detections.filter((d) => d.confirmedAt <= t).map(key));
  });

  it("reads the price step and ignores gaps smaller than 3 steps on Step indices", () => {
    // Bars whose prices are multiples of 0.1 but whose closes always differ by 3+ steps.
    const bars: Bar[] = Array.from({ length: 50 }, (_, i) => {
      const c = 5000 + (i % 2 ? 0.3 : 0) + i * 0.5;
      return { time: i * 60, open: c - 0.4, close: c, high: c + 0.1, low: c - 0.6 };
    });
    expect(priceStep(bars, 1)).toBe(0.1);
    const s = syntheticEngineParams("step", bars, 1);
    expect(s.params.minZoneSize).toBeCloseTo(0.3);
    expect(syntheticEngineParams("volatility", bars, 4).params).toEqual({});
    expect(priceStep([{ time: 0, open: 1.2345, close: 1.2347, high: 1.2349, low: 1.2344 }], 4)).toBe(0.0001);
  });
});
