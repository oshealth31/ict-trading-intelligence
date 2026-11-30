import { describe, expect, it } from "vitest";
import { classifyActiveSymbols, decimalsFromPip, familyFromName, forexSymbolFromApi, apiSymbolFromForex } from "./classify";
import { dailyToMonthly, dailyToWeekly, ticksToCandles } from "./aggregate";
import { markCompleteness, validateCandles } from "./validate";
import { weekStart } from "./timeframes";
import type { Candle } from "./types";

const c = (time: number, o: number, h: number, l: number, cl: number, complete = true): Candle => ({ time, open: o, high: h, low: l, close: cl, complete });

describe("instrument discovery", () => {
  it("maps Deriv Forex codes to our pair symbols and back", () => {
    expect(forexSymbolFromApi("frxEURUSD")).toBe("EUR/USD");
    expect(forexSymbolFromApi("R_75")).toBeNull();
    expect(apiSymbolFromForex("GBP/JPY")).toBe("frxGBPJPY");
  });

  it("classifies synthetic families by name, most specific first", () => {
    expect(familyFromName("Volatility 75 Index")).toBe("volatility");
    expect(familyFromName("Volatility 75 (1s) Index")).toBe("volatility-1s");
    expect(familyFromName("Boom 1000 Index")).toBe("boom-crash");
    expect(familyFromName("Crash 500 Index")).toBe("boom-crash");
    expect(familyFromName("Step Index 200")).toBe("step");
    expect(familyFromName("Multi Step 2 Index")).toBe("multi-step");
    expect(familyFromName("Jump 25 Index")).toBe("jump");
    expect(familyFromName("Range Break 100 Index")).toBe("range-break");
    expect(familyFromName("Something New Index")).toBe("other");
  });

  it("converts pip values to display decimals", () => {
    expect(decimalsFromPip(0.00001)).toBe(5);
    expect(decimalsFromPip(0.001)).toBe(3);
    expect(decimalsFromPip(0.01)).toBe(2);
    expect(decimalsFromPip(4)).toBe(4);
  });

  it("keeps supported Forex pairs and all synthetics, skips other markets", () => {
    const out = classifyActiveSymbols([
      { underlying_symbol: "frxEURUSD", underlying_symbol_name: "EUR/USD", market: "forex", pip_size: 0.00001, exchange_is_open: 1 },
      { underlying_symbol: "frxUSDMXN", underlying_symbol_name: "USD/MXN", market: "forex", pip_size: 0.0001 },
      { underlying_symbol: "R_75", underlying_symbol_name: "Volatility 75 Index", market: "synthetic_index", pip_size: 0.0001, exchange_is_open: 1 },
      { underlying_symbol: "OTC_SPC", underlying_symbol_name: "US 500", market: "indices" },
    ]);
    expect(out.map((i) => i.name)).toEqual(["Volatility 75 Index", "EUR/USD"]);
    const v75 = out.find((i) => i.apiSymbol === "R_75")!;
    expect(v75.market).toBe("deriv");
    expect(v75.family).toBe("volatility");
    expect(v75.decimals).toBe(4);
    expect(out.find((i) => i.apiSymbol === "frxEURUSD")!.forexSymbol).toBe("EUR/USD");
  });
});

describe("candle validation", () => {
  it("removes impossible, duplicated and out-of-order bars and reports them", () => {
    const { candles, report } = validateCandles(
      [c(60, 1, 2, 0.5, 1.5), c(60, 1, 2, 0.5, 1.5), c(120, 1, 0.9, 0.5, 0.8), c(180, 1, 2, 1.2, 1.5), c(240, 1, 2, 0.5, NaN), c(30, 1, 2, 0.5, 1.5), c(300, 1, 2, 0.5, 1.5)],
      60,
    );
    expect(candles.map((x) => x.time)).toEqual([60, 300]);
    expect(report.errors.map((e) => e.code)).toEqual(["duplicate_time", "high_below_body", "low_above_body", "non_finite", "out_of_order"]);
    expect(report.removed).toBe(5);
    expect(report.ok).toBe(false);
  });

  it("reports gaps as warnings without filling them", () => {
    const { candles, report } = validateCandles([c(0, 1, 2, 0, 1), c(60, 1, 2, 0, 1), c(300, 1, 2, 0, 1)], 60);
    expect(candles).toHaveLength(3);
    expect(report.ok).toBe(true);
    expect(report.warnings[0]!.code).toBe("gap");
    expect(report.warnings[0]!.detail).toMatch(/^3 bar/);
  });

  it("marks the still-forming bar as incomplete", () => {
    const out = markCompleteness([c(0, 1, 1, 1, 1), c(60, 1, 1, 1, 1)], 60, 100);
    expect(out.map((x) => x.complete)).toEqual([true, false]);
  });
});

describe("aggregation", () => {
  it("builds candles from ticks and leaves empty buckets out", () => {
    const ticks = [
      { symbol: "X", epoch: 0, quote: 10 },
      { symbol: "X", epoch: 20, quote: 12 },
      { symbol: "X", epoch: 59, quote: 9 },
      { symbol: "X", epoch: 185, quote: 11 },
    ];
    const out = ticksToCandles(ticks, 60, 200);
    expect(out).toEqual([
      { time: 0, open: 10, high: 12, low: 9, close: 9, complete: true },
      { time: 180, open: 11, high: 11, low: 11, close: 11, complete: false },
    ]);
  });

  it("groups daily bars into Monday-start weeks", () => {
    const mon = Date.UTC(2026, 10, 23) / 1000; // Monday 23 Nov 2026
    expect(weekStart(mon + 3 * 86400)).toBe(mon);
    const days = [0, 1, 2, 3, 4, 7].map((d, i) => c(mon + d * 86400, 10 + i, 12 + i, 8 + i, 11 + i));
    const weeks = dailyToWeekly(days, mon + 20 * 86400);
    expect(weeks).toHaveLength(2);
    expect(weeks[0]).toMatchObject({ time: mon, open: 10, high: 16, low: 8, close: 15, complete: true });
    expect(weeks[1]).toMatchObject({ time: mon + 7 * 86400, open: 15, close: 16 });
  });

  it("marks the current month incomplete", () => {
    const nov1 = Date.UTC(2026, 10, 1) / 1000;
    const oct31 = Date.UTC(2026, 9, 31) / 1000;
    const months = dailyToMonthly([c(oct31, 1, 2, 0.5, 1.5), c(nov1, 1.5, 3, 1, 2)], Date.UTC(2026, 10, 29) / 1000);
    expect(months.map((m) => m.complete)).toEqual([true, false]);
  });
});

describe("Forex weekend gaps", () => {
  const bar = (iso: string) => {
    const t = Date.parse(iso) / 1000;
    return { time: t, open: 1, high: 1.1, low: 0.9, close: 1, complete: true };
  };
  it("does not report the weekend close as missing data, but still reports other gaps", () => {
    const m5 = [bar("2026-11-27T21:50:00Z"), bar("2026-11-27T21:55:00Z"), bar("2026-11-29T22:05:00Z"), bar("2026-11-30T03:00:00Z")];
    const fx = validateCandles(m5, 300, { forexWeekends: true }).report.warnings;
    expect(fx).toHaveLength(1); // the Monday-morning hole is real
    expect(fx[0]!.detail).toMatch(/2026-11-30T03:00/);
    expect(validateCandles(m5, 300).report.warnings).toHaveLength(2); // synthetics trade 24/7: a weekend gap is a real gap
    const daily = [bar("2026-11-26T00:00:00Z"), bar("2026-11-27T00:00:00Z"), bar("2026-11-30T00:00:00Z")];
    expect(validateCandles(daily, 86400, { forexWeekends: true }).report.warnings).toHaveLength(0);
    const christmas = [bar("2026-12-24T00:00:00Z"), bar("2026-12-28T00:00:00Z")]; // Thu → Mon: Friday holiday is still reported
    expect(validateCandles(christmas, 86400, { forexWeekends: true }).report.warnings).toHaveLength(1);
  });
});
