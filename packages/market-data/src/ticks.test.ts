import { describe, expect, it } from "vitest";
import { anchoredTickBars, cleanTicks, tickBarBlockSec, isTickTimeframe, medianInterval, parseTickTimeframe, TickBuffer, ticksToTickBars, TICK_BAR_BLOCK_SEC } from "./ticks";
import { describeHours, isOpenAt, parseTradingTimes } from "./trading-times";
import type { Tick } from "./types";

const t = (epoch: number, quote: number): Tick => ({ symbol: "R_75", epoch, quote });

describe("tick cleaning", () => {
  it("sorts, drops invalid, duplicate and conflicting ticks, keeping the first", () => {
    const { ticks, report } = cleanTicks([t(4, 4), t(2, 2), t(2, 2), t(2, 9), t(6, NaN), t(6, 6)]);
    expect(ticks.map((x) => [x.epoch, x.quote])).toEqual([[2, 2], [4, 4], [6, 6]]);
    expect(report).toMatchObject({ received: 6, kept: 3, invalid: 1, duplicates: 1, conflicts: 1, outOfOrder: 1, intervalSec: 2 });
  });

  it("reports gaps against the instrument's own tick rate", () => {
    const ticks = [0, 2, 4, 6, 8, 60, 62, 64].map((e) => t(1_800_000_000 + e, 1));
    const { report } = cleanTicks(ticks);
    expect(report.gaps).toEqual([{ from: 1_800_000_008, to: 1_800_000_060, seconds: 52, reason: "missing" }]);
  });

  it("labels a gap 'closed' only when trading hours say the market was shut throughout", () => {
    const ticks = [t(1000, 1), t(1002, 1), t(1004, 1), t(5000, 1), t(5002, 1)];
    expect(cleanTicks(ticks, { isOpen: (e) => e <= 1004 || e >= 5000 }).report.gaps[0]!.reason).toBe("closed");
    expect(cleanTicks(ticks, { isOpen: (e) => e <= 1004 || (e > 3000 && e < 3100) || e >= 5000 }).report.gaps[0]!.reason).toBe("missing");
  });

  it("computes a median interval", () => {
    expect(medianInterval([0, 1, 2, 10])).toBe(1);
    expect(medianInterval([5])).toBeNull();
  });
});

describe("bars from ticks", () => {
  it("builds N-tick bars and leaves the partial last bar incomplete", () => {
    const bars = ticksToTickBars([1, 3, 2, 5, 4].map((q, i) => t(100 + i, q)), 2);
    expect(bars).toEqual([
      { time: 100, open: 1, high: 3, low: 1, close: 3, complete: true, ticks: 2, end: 101 },
      { time: 102, open: 2, high: 5, low: 2, close: 5, complete: true, ticks: 2, end: 103 },
      { time: 104, open: 4, high: 4, low: 4, close: 4, complete: false, ticks: 1, end: 104 },
    ]);
  });

  it("anchors tick bars to fixed blocks so a different fetch window gives the same bars", () => {
    const B = TICK_BAR_BLOCK_SEC;
    const ticks = Array.from({ length: 500 }, (_, i) => t(B * 10 - 400 + i * 2, 100 + Math.sin(i)));
    const now = B * 10 + 1000;
    const full = anchoredTickBars(ticks, 7, now);
    const later = anchoredTickBars(ticks.slice(150), 7, now); // window starts later, inside the second block
    const key = (c: { time: number; close: number; complete: boolean }) => `${c.time}:${c.close}:${c.complete}`;
    const secondBlock = full.filter((c) => c.time >= B * 10).map(key);
    expect(later.filter((c) => c.time >= B * 10 && c.time >= ticks[150]!.epoch).length).toBeGreaterThan(0);
    // Every bar of the second block computed from the later window matches the full window,
    // because counting restarts at the block boundary.
    expect(later.filter((c) => c.time >= B * 10).map(key)).toEqual(secondBlock);
    // The first block's last bar is short but complete once the block has ended.
    const lastOfFirst = full.filter((c) => c.time < B * 10).at(-1)!;
    expect(lastOfFirst.complete).toBe(true);
  });

  it("sizes tick-bar blocks to the bar size, always dividing the day", () => {
    expect([10, 100, 250, 500, 1000].map(tickBarBlockSec)).toEqual([3600, 3600, 7200, 10800, 21600]);
    for (const n of [10, 250, 500, 1000]) expect(86400 % tickBarBlockSec(n)).toBe(0);
  });

  it("knows which timeframes are built from ticks", () => {
    expect(parseTickTimeframe("100T")).toEqual({ kind: "ticks", n: 100 });
    expect(parseTickTimeframe("15S")).toEqual({ kind: "seconds", seconds: 15 });
    expect(isTickTimeframe("1M")).toBe(false);
    expect(isTickTimeframe("7T")).toBe(false);
  });
});

describe("tick buffer", () => {
  it("never accepts a tick at or before the newest one, and merges history without duplicates", () => {
    const b = new TickBuffer(5);
    expect(b.add(t(10, 1))).toBe(true);
    expect(b.add(t(10, 2))).toBe(false);
    expect(b.add(t(9, 2))).toBe(false);
    expect(b.merge([t(6, 1), t(8, 1), t(10, 9)])).toBe(2);
    expect(b.list().map((x) => x.epoch)).toEqual([6, 8, 10]);
    for (let e = 11; e <= 14; e++) b.add(t(e, 1));
    expect(b.size).toBe(5);
    expect(b.since(12).map((x) => x.epoch)).toEqual([13, 14]);
  });
});

describe("trading hours", () => {
  const raw = {
    trading_times: {
      markets: [
        {
          name: "Derived",
          submarkets: [
            { name: "Continuous Indices", symbols: [{ name: "Volatility 75 Index", underlying_symbol: "R_75", times: { open: ["00:00:00"], close: ["23:59:59"] }, trading_days: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] }] },
            { name: "Forex Basket", symbols: [{ name: "EUR Basket", underlying_symbol: "WLDEUR", times: { open: ["--"], close: ["--"] }, trading_days: ["Mon", "Tue", "Wed", "Thu", "Fri"] }] },
          ],
        },
      ],
    },
  };
  const hours = parseTradingTimes(raw);
  const sat = Date.UTC(2026, 10, 28, 12) / 1000;
  const mon = Date.UTC(2026, 10, 30, 12) / 1000;

  it("reads sessions and days; '--' means closed", () => {
    expect(isOpenAt(hours, "R_75", sat)).toBe(true);
    expect(isOpenAt(hours, "WLDEUR", sat)).toBe(false);
    expect(isOpenAt(hours, "WLDEUR", mon)).toBe(false);
    expect(isOpenAt(hours, "UNKNOWN", mon)).toBeNull();
    expect(describeHours(hours.R_75!)).toBe("Every day, 00:00–23:59 GMT");
  });
});
