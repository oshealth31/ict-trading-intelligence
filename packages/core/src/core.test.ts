import { describe, expect, it } from "vitest";
import {
  DERIV_FAMILY_PROFILES,
  FOREX_INSTRUMENTS,
  MARKET_FEATURES,
  PROVENANCE,
  familyProfile,
  pipSize,
  priceDistanceInPips,
  timeframesFor,
} from "./index";

const bySymbol = (s: string) => {
  const inst = FOREX_INSTRUMENTS.find((i) => i.symbol === s);
  if (!inst) throw new Error(s);
  return inst;
};

describe("forex instruments", () => {
  it("lists the 13 pairs from the specification", () => {
    expect(FOREX_INSTRUMENTS).toHaveLength(13);
    expect(FOREX_INSTRUMENTS.filter((i) => i.group === "major")).toHaveLength(7);
  });

  it("uses 0.0001 pips for non-JPY pairs and 0.01 for JPY pairs", () => {
    expect(pipSize(bySymbol("EUR/USD"))).toBeCloseTo(0.0001, 10);
    expect(pipSize(bySymbol("USD/JPY"))).toBeCloseTo(0.01, 10);
    expect(pipSize(bySymbol("GBP/JPY"))).toBeCloseTo(0.01, 10);
  });

  it("converts price distance to pips per instrument", () => {
    expect(priceDistanceInPips(0.0025, bySymbol("EUR/USD"))).toBe(25);
    expect(priceDistanceInPips(0.25, bySymbol("USD/JPY"))).toBe(25);
    expect(priceDistanceInPips(-0.00123, bySymbol("GBP/USD"))).toBe(12.3);
  });
});

describe("market environments", () => {
  it("switches off Forex sessions and the calendar for Deriv", () => {
    expect(MARKET_FEATURES.forex.sessions).toBe(true);
    expect(MARKET_FEATURES.forex.economicCalendar).toBe(true);
    expect(MARKET_FEATURES.deriv.sessions).toBe(false);
    expect(MARKET_FEATURES.deriv.economicCalendar).toBe(false);
  });

  it("uses different risk models", () => {
    expect(MARKET_FEATURES.forex.riskModel).toBe("pip");
    expect(MARKET_FEATURES.deriv.riskModel).toBe("contract");
  });

  it("has the three Deriv statuses and nine Forex statuses", () => {
    expect(MARKET_FEATURES.deriv.statuses).toEqual(["Monitoring", "Confirmed setup", "No trade"]);
    expect(MARKET_FEATURES.forex.statuses).toHaveLength(9);
  });

  it("offers 30M and tick timeframes only for Deriv", () => {
    expect(timeframesFor("deriv")).toContain("30M");
    expect(timeframesFor("deriv")).toContain("Ticks");
    expect(timeframesFor("forex")).not.toContain("Ticks");
  });
});

describe("deriv family profiles", () => {
  it("has a unique profile per family", () => {
    const families = DERIV_FAMILY_PROFILES.map((p) => p.family);
    expect(new Set(families).size).toBe(families.length);
  });

  it("warns that Boom/Crash spike timing is not predicted", () => {
    expect(familyProfile("boom-crash").cautions.join(" ")).toMatch(/never predicted/i);
  });
});

describe("provenance", () => {
  it("marks demo data and AI estimates as not for trading", () => {
    expect(PROVENANCE.demo.notForTrading).toBe(true);
    expect(PROVENANCE["ai-estimate"].notForTrading).toBe(true);
    expect(PROVENANCE.live.notForTrading).toBe(false);
  });
});
