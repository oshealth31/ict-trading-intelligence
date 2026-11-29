import { describe, expect, it } from "vitest";
import { analyze, randomBars } from "@ict/ict-engine/testing-entry";
import { buildOverlays } from "./overlays";

describe("chart overlays", () => {
  const a = analyze({ bars: randomBars(5, 300, 900), timeframe: "15M" });

  it("draws only gaps and order blocks still active at the last bar", () => {
    const o = buildOverlays(a, new Set(["fvg", "ob"]));
    const ids = new Set(o.boxes.map((b) => b.id));
    for (const d of a.detections.filter((x) => ids.has(x.id))) {
      expect(d.states.some((s) => ["filled", "inverted", "invalidated"].includes(s.state))).toBe(false);
    }
    expect(o.boxes.length).toBeGreaterThan(0);
  });

  it("respects layer toggles", () => {
    expect(buildOverlays(a, new Set()).boxes).toEqual([]);
    expect(buildOverlays(a, new Set(["structure"])).markers.every((m) => m.text === "BOS" || m.text === "MSS")).toBe(true);
  });
});
