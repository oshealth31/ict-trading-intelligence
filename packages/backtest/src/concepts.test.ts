import { describe, expect, it } from "vitest";
import { analyze, type Analysis, type Bar, type Detection } from "@ict/ict-engine";
import { validateConcepts } from "./concepts";

function randomWalk(n: number, seed: number): Bar[] {
  let s = seed;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out: Bar[] = [];
  let p = 1000;
  for (let i = 0; i < n; i++) {
    const open = p;
    const close = p + (r() - 0.5) * 2;
    const high = Math.max(open, close) + r() * 0.6;
    const low = Math.min(open, close) - r() * 0.6;
    out.push({ time: 1_800_000_000 + i * 60, open, high, low, close });
    p = close;
  }
  return out;
}

describe("concept validation against history (Deriv Stage D)", () => {
  const bars = randomWalk(4000, 42);
  const analysis = analyze({ bars, timeframe: "1M" });

  it("finds no concept better than random on a pure random walk", () => {
    const v = validateConcepts(bars, analysis);
    expect(v.results.map((r) => r.key)).toEqual(["fvg-fill", "swing-taken", "bos-follow-through", "ob-reaction", "sweep-reversal"]);
    for (const r of v.results) {
      expect(r.verdict).not.toBe("better-than-random");
      expect(r.events).toBeGreaterThan(0);
      expect(r.baselineEvents).toBeGreaterThan(0);
    }
    // Plenty of events: the "no difference" answer is a measured one, not a lack of data.
    expect(v.results.find((r) => r.key === "swing-taken")!.events).toBeGreaterThan(100);
  });

  it("detects a real difference when one exists", () => {
    // A fake concept that, by construction, is always followed by price reaching its midpoint.
    const fake: Detection[] = [];
    for (let i = 100; i < bars.length - 30; i += 15) {
      let k = -1;
      for (let m = i + 1; m <= i + 20; m++) if (bars[m]!.low < bars[i]!.close - 1.5) { k = m; break; }
      if (k < 0) continue;
      const ce = bars[i]!.close - 1.5;
      fake.push({ id: `fvg:${i}`, concept: "fvg", direction: "bullish", timeframe: "1M", formedAt: bars[i - 2]!.time, confirmedAt: bars[i]!.time, low: ce - 0.1, high: ce + 0.1, states: [{ state: "open", at: bars[i]!.time }], evidence: { rule: "test", params: {}, bars: [bars[i]!.time] }, explanation: "", tags: {} });
    }
    const a: Analysis = { ...analysis, detections: fake };
    const r = validateConcepts(bars, a).results.find((x) => x.key === "fvg-fill")!;
    expect(r.events).toBe(fake.length);
    expect(r.rate).toBe(1);
    expect(r.verdict).toBe("better-than-random");
    expect(r.summary).toMatch(/Behaves differently from random/);
  });

  it("says when there is not enough data, and ignores spike-driven patterns", () => {
    const few = randomWalk(300, 7);
    const v = validateConcepts(few, analyze({ bars: few, timeframe: "1M" }));
    expect(v.results.some((r) => r.verdict === "insufficient-data")).toBe(true);
    const spiky: Analysis = { ...analysis, detections: analysis.detections.map((d) => ({ ...d, tags: { ...d.tags, spikeDriven: true } })) };
    expect(validateConcepts(bars, spiky).results.every((r) => r.events === 0 && r.verdict === "insufficient-data")).toBe(true);
  });

  it("is deterministic for a given seed", () => {
    expect(validateConcepts(bars, analysis, { seed: 3 })).toEqual(validateConcepts(bars, analysis, { seed: 3 }));
  });
});
