import { describe, expect, it } from "vitest";
import { NAV } from "./nav";
import { instrumentsFor } from "./demo-view";
import { NO_TRADE_MESSAGE } from "../components/ui";

describe("navigation", () => {
  it("has the 11 sections from the specification, in order", () => {
    expect(NAV.map((n) => n.label)).toEqual([
      "Dashboard", "Live Market", "Chart Analysis", "ICT Trading Signals", "AI Trading Analyst",
      "Strategy Library", "Economic Calendar", "Backtesting", "Trading Journal", "Risk Management", "Settings",
    ]);
  });
});

describe("market switching", () => {
  it("shows Forex pairs in FOREX mode and synthetic indices in DERIV mode", () => {
    expect(instrumentsFor("forex").map((i) => i.name)).toContain("EUR/USD");
    expect(instrumentsFor("forex").some((i) => /Index/.test(i.name))).toBe(false);
    expect(instrumentsFor("deriv").map((i) => i.name)).toContain("Volatility 75 Index");
    expect(instrumentsFor("deriv").some((i) => i.name.includes("/"))).toBe(false);
  });
});

describe("no-trade wording", () => {
  it("matches the specification exactly", () => {
    expect(NO_TRADE_MESSAGE).toBe("NO TRADE — The required ICT conditions have not been confirmed.");
  });
});
