import { describe, expect, it } from "vitest";
import { analyze } from "./analyze";
import { keyLevels } from "./levels";
import { randomBars } from "./testing";
import type { Detection } from "./types";

/**
 * No-repaint / no-look-ahead property.
 *
 * For every prefix of a series, analysing only the prefix must give exactly
 * the detections the full analysis says were known at that time, with
 * state histories cut at that time. If any detector peeked at a later bar,
 * or rewrote a past label, this fails.
 */
function knownAt(full: Detection[], t: number): Detection[] {
  return full
    .filter((d) => d.confirmedAt <= t)
    .map((d) => ({ ...d, states: d.states.filter((s) => s.at <= t) }));
}

describe("no repainting and no look-ahead", () => {
  const cases = [
    { seed: 1, tf: "15M", step: 900 },
    { seed: 7, tf: "1H", step: 3600 },
    { seed: 42, tf: "4H", step: 14400 },
    { seed: 99, tf: "5M", step: 300 },
  ];

  for (const c of cases) {
    it(`replays seed ${c.seed} on ${c.tf} bar by bar`, () => {
      const bars = randomBars(c.seed, 400, c.step);
      const keys = keyLevels(bars, "forex-ny-17", c.step, c.tf);
      const full = analyze({ bars, timeframe: c.tf, keyLevels: keys });
      expect(full.detections.length).toBeGreaterThan(50); // the test must exercise real detections

      for (let k = 20; k < bars.length; k += 13) {
        const prefix = bars.slice(0, k + 1);
        const part = analyze({ bars: prefix, timeframe: c.tf, keyLevels: keys });
        expect(part.detections, `prefix ending at bar ${k}`).toEqual(knownAt(full.detections, bars[k]!.time));
      }
    });
  }

  it("exercises every main concept somewhere in the property data", () => {
    const seen = new Set<string>();
    for (const c of cases) {
      const bars = randomBars(c.seed, 400, c.step);
      for (const d of analyze({ bars, timeframe: c.tf, keyLevels: keyLevels(bars, "forex-ny-17", c.step, c.tf) }).detections) seen.add(d.concept);
    }
    for (const concept of ["swing-high", "swing-low", "bos", "mss", "cisd", "displacement", "fvg", "order-block", "liquidity-sweep", "pdh", "pdl"]) {
      expect(seen, concept).toContain(concept);
    }
  });
});
