import { describe, expect, it } from "vitest";
import { NO_TRADE, ago, biasLabel, dashboardTone, inMinutes } from "./dashboard";
import { initialSymbol } from "./deep-link";

describe("dashboard display helpers", () => {
  it("never shows a study-only headline as a recommendation", () => {
    expect(dashboardTone(NO_TRADE)).toBe("none");
    expect(dashboardTone("No synthetic indices on your dashboard.")).toBe("none");
    expect(dashboardTone("1 recommended setup (confirmed, and the strategy is validated on that index).")).toBe("recommended");
    expect(dashboardTone("2 confirmed setups, but no strategy is validated on those indices: study only.")).toBe("watch");
    expect(dashboardTone("Monitoring 3 strategies on your synthetic indices; nothing confirmed.")).toBe("watch");
  });

  it("formats times and bias", () => {
    expect([ago(30), ago(600), ago(7200), ago(200000)]).toEqual(["just now", "10 min ago", "2 h ago", "2 d ago"]);
    expect([inMinutes(-5), inMinutes(90), inMinutes(7200)]).toEqual(["now", "in 2 min", "in 2 h"]);
    expect([biasLabel("bullish"), biasLabel("bearish"), biasLabel("neutral")]).toEqual(["Bullish", "Bearish", "Neutral"]);
  });

  it("opens the linked symbol only when the list offers it", () => {
    const list = [{ apiSymbol: "R_75" }, { apiSymbol: "BOOM1000" }];
    expect(initialSymbol(list, "?symbol=BOOM1000")).toBe("BOOM1000");
    expect(initialSymbol(list, "?symbol=frxEURUSD")).toBe("R_75");
    expect(initialSymbol([], "")).toBe("");
  });
});
