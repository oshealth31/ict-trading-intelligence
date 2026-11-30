import { describe, expect, it } from "vitest";
import { liveBarSpec, suddenMoves, SYNTH_TIMEFRAME_GROUPS } from "./synthetic";

const bar = (time: number, open: number, close: number, wick = 0.5) => ({ time, open, close, high: Math.max(open, close) + wick, low: Math.min(open, close) - wick, complete: true });

describe("synthetic workspace helpers", () => {
  const quiet = Array.from({ length: 40 }, (_, i) => bar(i * 60, 100, 100.5));

  it("marks a past spike against the bars before it only", () => {
    const bars = [...quiet, bar(40 * 60, 100, 115), ...quiet.slice(0, 5).map((b, i) => ({ ...b, time: (41 + i) * 60 }))];
    expect(suddenMoves(bars)).toEqual([{ time: 2400, direction: "up", multiple: 10.7, range: 16 }]);
  });

  it("ignores the forming bar and needs enough history", () => {
    expect(suddenMoves([...quiet, { ...bar(40 * 60, 100, 85), complete: false }])).toEqual([]);
    expect(suddenMoves([...quiet.slice(0, 10), bar(600, 100, 130)])).toEqual([]);
  });

  it("gives live bar sizes for time, seconds and tick timeframes", () => {
    const native = { "1M": 60, "30M": 1800 };
    expect(liveBarSpec("30M", native)).toEqual({ secondsPerBar: 1800 });
    expect(liveBarSpec("15S", native)).toEqual({ secondsPerBar: 15 });
    expect(liveBarSpec("100T", native)).toEqual({ ticksPerBar: 100 });
    expect(liveBarSpec("D", native)).toEqual({});
  });

  it("offers 30M and tick timeframes", () => {
    const all = SYNTH_TIMEFRAME_GROUPS.flatMap((g) => g.tfs);
    expect(all).toContain("30M");
    expect(all).toContain("100T");
    expect(all).toContain("Ticks");
  });
});
