import { describe, expect, it } from "vitest";
import { conversionRate, pipValuePerLot, positionSize, ratesNeeded, tradePnl, SizingError } from "./sizing";
import { DEFAULT_PROFILE, evaluate, localDayStart, localWeekStart, summarise, type TradeRecord } from "./limits";

const base = { accountCurrency: "USD", balance: 10_000, riskPct: 1 };

describe("pip value per standard lot (USD account)", () => {
  it("is $10 when USD is the quote currency", () => {
    expect(pipValuePerLot("EUR/USD", "USD", {}).toNumber()).toBe(10);
    expect(pipValuePerLot("GBP/USD", "USD", {}).toNumber()).toBe(10);
  });
  it("divides by the price when USD is the base currency", () => {
    expect(pipValuePerLot("USD/JPY", "USD", { "USD/JPY": 150 }).toDecimalPlaces(4).toNumber()).toBe(6.6667);
    expect(pipValuePerLot("USD/CHF", "USD", { "USD/CHF": 0.8 }).toNumber()).toBe(12.5);
  });
  it("converts crosses through a live USD pair", () => {
    expect(pipValuePerLot("EUR/GBP", "USD", { "GBP/USD": 1.25 }).toNumber()).toBe(12.5);
    expect(pipValuePerLot("EUR/JPY", "USD", { "USD/JPY": 160 }).toNumber()).toBe(6.25);
    expect(pipValuePerLot("GBP/AUD", "USD", { "AUD/USD": 0.65 }).toNumber()).toBe(6.5);
  });
  it("refuses to guess when the conversion rate is missing", () => {
    expect(() => pipValuePerLot("EUR/GBP", "USD", {})).toThrow(SizingError);
    expect(() => conversionRate("GBP", "USD", {})).toThrow(/No live rate/);
  });
  it("lists the pairs needed for conversion", () => {
    expect(ratesNeeded("EUR/USD", "USD")).toEqual([]);
    expect(ratesNeeded("USD/JPY", "USD")).toEqual(["USD/JPY"]);
    expect(ratesNeeded("EUR/GBP", "USD")).toEqual(["GBP/USD"]);
    expect(ratesNeeded("AUD/JPY", "USD")).toEqual(["USD/JPY"]);
  });
});

describe("position size — worked examples", () => {
  it("EUR/USD: $100 risk over 20 pips = 0.50 lots", () => {
    const r = positionSize({ ...base, symbol: "EUR/USD", entry: 1.085, stop: 1.083, target: 1.089, rates: {} });
    expect([r.riskBudget, r.stopPips, r.pipValuePerLot, r.lots, r.actualRisk]).toEqual([100, 20, 10, 0.5, 100]);
    expect(r.rr).toBe(2);
    expect(r.rewardAmount).toBe(200);
  });
  it("USD/JPY at 150: 30 pips → 0.50 lots (no rounding error)", () => {
    const r = positionSize({ ...base, symbol: "USD/JPY", entry: 150, stop: 149.7, rates: { "USD/JPY": 150 } });
    expect(r.stopPips).toBe(30);
    expect(r.lots).toBe(0.5);
  });
  it("EUR/GBP with GBP/USD 1.25: 25 pips → 0.32 lots", () => {
    const r = positionSize({ ...base, symbol: "EUR/GBP", entry: 0.855, stop: 0.8525, rates: { "GBP/USD": 1.25 } });
    expect(r.lots).toBe(0.32);
    expect(r.actualRisk).toBe(100);
  });
  it("EUR/JPY with USD/JPY 160: 40 pips → 0.40 lots", () => {
    expect(positionSize({ ...base, symbol: "EUR/JPY", entry: 164, stop: 163.6, rates: { "USD/JPY": 160 } }).lots).toBe(0.4);
  });
  it("GBP/AUD: rounds DOWN so actual risk never exceeds the budget", () => {
    const r = positionSize({ ...base, symbol: "GBP/AUD", entry: 1.95, stop: 1.945, rates: { "AUD/USD": 0.65 } });
    expect(r.rawLots).toBeCloseTo(0.3077, 4);
    expect(r.lots).toBe(0.3);
    expect(r.actualRisk).toBeLessThanOrEqual(100);
    expect(r.actualRisk).toBe(97.5);
  });
  it("short trades size the same way", () => {
    expect(positionSize({ ...base, symbol: "EUR/USD", entry: 1.083, stop: 1.085, rates: {} }).lots).toBe(0.5);
  });
  it("says it cannot trade when the minimum lot would exceed the risk", () => {
    const r = positionSize({ accountCurrency: "USD", balance: 1000, riskPct: 0.5, symbol: "EUR/USD", entry: 1.08, stop: 1.07, rates: {} });
    expect(r.canTrade).toBe(false);
    expect(r.lots).toBe(0);
    expect(r.notes[0]).toMatch(/too wide/);
  });
  it("caps at the maximum lot size", () => {
    const r = positionSize({ accountCurrency: "USD", balance: 10_000_000, riskPct: 1, symbol: "EUR/USD", entry: 1.08, stop: 1.079, rates: {} });
    expect(r.lots).toBe(50);
  });
  it("flags a target on the wrong side", () => {
    expect(positionSize({ ...base, symbol: "EUR/USD", entry: 1.085, stop: 1.083, target: 1.08, rates: {} }).notes.join(" ")).toMatch(/wrong side/);
  });
  it("rejects bad input", () => {
    expect(() => positionSize({ ...base, symbol: "EUR/USD", entry: 1.08, stop: 1.08, rates: {} })).toThrow(/different/);
    expect(() => positionSize({ ...base, symbol: "XAU/USD", entry: 1, stop: 2, rates: {} })).toThrow(/No specification/);
  });
});

describe("trade P&L in the account currency", () => {
  it("EUR/USD long 0.5 lots +40 pips = +$200", () => {
    expect(tradePnl({ symbol: "EUR/USD", direction: "long", lots: 0.5, entry: 1.085, exit: 1.089, accountCurrency: "USD", rates: {} })).toBe(200);
  });
  it("USD/JPY short 1 lot +50 pips converts at the exit price", () => {
    expect(tradePnl({ symbol: "USD/JPY", direction: "short", lots: 1, entry: 150, exit: 149.5, accountCurrency: "USD", rates: {} })).toBe(334.45);
  });
});

describe("day and week boundaries", () => {
  it("uses local midnight in the profile's time zone", () => {
    const t = Date.UTC(2026, 10, 29, 21, 30) / 1000; // 23:30 in Gaborone (UTC+2)
    expect(localDayStart(t, "Africa/Gaborone")).toBe(Date.UTC(2026, 10, 28, 22, 0) / 1000);
    const later = Date.UTC(2026, 10, 29, 22, 30) / 1000; // 00:30 next day in Gaborone
    expect(localDayStart(later, "Africa/Gaborone")).toBe(Date.UTC(2026, 10, 29, 22, 0) / 1000);
  });
  it("handles daylight saving zones", () => {
    const t = Date.UTC(2026, 6, 15, 3, 0) / 1000; // 23:00 EDT on 14 July
    expect(localDayStart(t, "America/New_York")).toBe(Date.UTC(2026, 6, 14, 4, 0) / 1000);
  });
  it("starts the week on Monday", () => {
    const sun = Date.UTC(2026, 10, 29, 12, 0) / 1000; // Sunday
    expect(new Date(localWeekStart(sun, "Africa/Gaborone") * 1000 + 2 * 3600 * 1000).getUTCDay()).toBe(1);
  });
});

describe("protections", () => {
  const now = Date.UTC(2026, 10, 29, 12, 0) / 1000;
  const hour = 3600;
  const trade = (p: Partial<TradeRecord>): TradeRecord => ({ id: Math.random().toString(), symbol: "EUR/USD", market: "forex", direction: "long", openedAt: now - 5 * hour, closedAt: now - 4 * hour, riskAmount: 50, pnl: 0, ...p });
  const proposal = { symbol: "EUR/USD", market: "forex" as const, direction: "long" as const, riskAmount: 50, rr: 2.5 };
  const fail = (e: ReturnType<typeof evaluate>, id: string) => e.checks.find((c) => c.id === id)?.result;

  it("allows a clean trade (news is a warning when the calendar is unavailable)", () => {
    const e = evaluate(DEFAULT_PROFILE, [], proposal, now);
    expect(e.allowed).toBe(true);
    expect(fail(e, "news")).toBe("warn");
  });

  it("blocks when R:R is below the minimum", () => {
    expect(fail(evaluate(DEFAULT_PROFILE, [], { ...proposal, rr: 1.5 }, now), "rr")).toBe("fail");
  });

  it("blocks oversize positions", () => {
    expect(fail(evaluate(DEFAULT_PROFILE, [], { ...proposal, riskAmount: 300 }, now), "size")).toBe("fail");
  });

  it("blocks when the worst case would breach the daily loss limit (incl. open risk)", () => {
    const e = evaluate(DEFAULT_PROFILE, [trade({ pnl: -120 }), trade({ closedAt: null, pnl: null, riskAmount: 40 })], proposal, now);
    expect(e.summary.dailyLossLimit).toBe(200);
    expect(fail(e, "daily")).toBe("fail"); // 120 + 40 + 50 = 210 > 200
  });

  it("blocks after the maximum number of trades today", () => {
    const t = [trade({ pnl: 10 }), trade({ pnl: 10 }), trade({ pnl: 10 })];
    expect(fail(evaluate(DEFAULT_PROFILE, t, proposal, now), "count")).toBe("fail");
  });

  it("enforces a cooldown after a loss (revenge trading)", () => {
    const e = evaluate(DEFAULT_PROFILE, [trade({ closedAt: now - 10 * 60, pnl: -30 })], proposal, now);
    expect(fail(e, "cooldown")).toBe("fail");
    expect(e.checks.find((c) => c.id === "cooldown")!.detail).toMatch(/Wait 20 more minutes/);
  });

  it("stops for the day after consecutive losses", () => {
    const t = [trade({ closedAt: now - 3 * hour, pnl: -20 }), trade({ closedAt: now - 2 * hour, pnl: -20 })];
    expect(fail(evaluate(DEFAULT_PROFILE, t, proposal, now), "streak")).toBe("fail");
  });

  it("warns, then blocks, on correlated currency exposure", () => {
    const open = trade({ symbol: "EUR/USD", direction: "long", closedAt: null, pnl: null, riskAmount: 50 });
    const gbp = { ...proposal, symbol: "GBP/USD" }; // both short USD
    expect(fail(evaluate(DEFAULT_PROFILE, [open], gbp, now), "correlation")).toBe("warn");
    const bigger = trade({ symbol: "EUR/USD", direction: "long", closedAt: null, pnl: null, riskAmount: 120 });
    expect(fail(evaluate(DEFAULT_PROFILE, [bigger], gbp, now), "correlation")).toBe("fail");
    const opposite = { ...proposal, symbol: "USD/JPY" }; // long USD: offsets, not correlated
    expect(fail(evaluate(DEFAULT_PROFILE, [open], opposite, now), "correlation")).toBe("pass");
  });

  it("blocks inside a news window for the symbol's currencies only", () => {
    const cpi = { connected: true, windows: [{ title: "US CPI", currency: "USD", from: now - 600, to: now + 600 }] };
    expect(fail(evaluate(DEFAULT_PROFILE, [], proposal, now, cpi), "news")).toBe("fail");
    expect(fail(evaluate(DEFAULT_PROFILE, [], { ...proposal, symbol: "EUR/GBP" }, now, cpi), "news")).toBe("pass");
  });

  it("warns when a blackout starts within the hour, passes when clear", () => {
    const soon = { connected: true, windows: [{ title: "FOMC", currency: "USD", from: now + 1200, to: now + 4800 }] };
    const e = evaluate(DEFAULT_PROFILE, [], proposal, now, soon);
    expect(fail(e, "news")).toBe("warn");
    expect(e.checks.find((c) => c.id === "news")!.detail).toMatch(/starts in 20 min/);
    expect(e.allowed).toBe(true);
    expect(fail(evaluate(DEFAULT_PROFILE, [], proposal, now, { connected: true, windows: [] }), "news")).toBe("pass");
  });

  it("does not apply news or currency correlation to synthetics", () => {
    const e = evaluate(DEFAULT_PROFILE, [], { ...proposal, symbol: "R_75", market: "deriv" }, now, { connected: true, windows: [{ title: "US CPI", currency: "USD", from: now - 1, to: now + 1 }] });
    expect(fail(e, "news")).toBe("pass");
    expect(e.checks.find((c) => c.id === "correlation")).toBeUndefined();
  });

  it("summarises today and this week", () => {
    const s = summarise(DEFAULT_PROFILE, [trade({ pnl: -50 }), trade({ pnl: 80 }), trade({ openedAt: now - 3 * 86400 - hour, closedAt: now - 3 * 86400, pnl: 30 })], now);
    expect(s.todayPnl).toBe(30);
    expect(s.tradesToday).toBe(2);
  });
});
