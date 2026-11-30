import { describe, expect, it } from "vitest";
import { classifyActiveSymbols, diffCatalogue, familyOf, SUBMARKET_FAMILIES, type RawActiveSymbol } from "./index";
import fixture from "./fixtures/active-symbols-2026-11-30.json";

const raw = fixture.active_symbols as RawActiveSymbol[];

describe("Deriv Stage A: instrument discovery against the real catalogue", () => {
  const list = classifyActiveSymbols(raw);
  const deriv = list.filter((i) => i.market === "deriv");

  it("keeps all 52 synthetics, the supported Forex pair, and skips other markets", () => {
    expect(deriv).toHaveLength(52);
    expect(list.filter((i) => i.market === "forex").map((i) => i.apiSymbol)).toEqual(["frxEURUSD"]);
    expect(list.some((i) => i.apiSymbol === "OTC_SPC")).toBe(false);
  });

  it("puts every live synthetic in a known family (none left as 'other')", () => {
    expect(deriv.filter((i) => i.family === "other")).toEqual([]);
    const count = (f: string) => deriv.filter((i) => i.family === f).length;
    expect(count("volatility")).toBe(5);
    expect(count("volatility-1s")).toBe(8);
    expect(count("boom-crash")).toBe(20);
    expect(count("jump")).toBe(5);
    expect(count("step")).toBe(5);
    expect(count("range-break")).toBe(2);
    expect(count("daily-trend")).toBe(2);
    expect(count("forex-basket")).toBe(4);
    expect(count("commodity-basket")).toBe(1);
  });

  it("uses the feed's pip size, not a Forex assumption", () => {
    const by = (s: string) => deriv.find((i) => i.apiSymbol === s)!;
    expect(by("R_75").decimals).toBe(4);
    expect(by("BOOM150N").decimals).toBe(5);
    expect(by("stpRNG").decimals).toBe(1);
    expect(by("1HZ100V").decimals).toBe(2);
  });

  it("decides family by submarket code, using the name only to split or as a fallback", () => {
    expect(familyOf("random_index", "Volatility 75 (1s) Index", "1HZ75V")).toBe("volatility-1s");
    expect(familyOf("random_index", "Volatility 75 Index", "R_75")).toBe("volatility");
    expect(familyOf("step_index", "Multi Step 2 Index")).toBe("multi-step");
    expect(familyOf("crash_index", "Crash 500 Index")).toBe("boom-crash");
    expect(familyOf("some_new_code", "Trek Up Index")).toBe("trek");
    expect(familyOf("some_new_code", "Brand New Index")).toBe("other");
    expect(Object.keys(SUBMARKET_FAMILIES)).toHaveLength(8);
  });
});

describe("catalogue changes", () => {
  const base = classifyActiveSymbols(raw);

  it("reports nothing when the list is unchanged", () => {
    expect(diffCatalogue(base, base)).toEqual({ added: [], removed: [], suspended: [], resumed: [] });
  });

  it("reports additions, removals, suspensions and resumptions by symbol", () => {
    const next = base
      .filter((i) => i.apiSymbol !== "JD10")
      .map((i) => (i.apiSymbol === "R_75" ? { ...i, isSuspended: true } : i))
      .concat({ ...base.find((i) => i.apiSymbol === "R_10")!, apiSymbol: "R_NEW", name: "Volatility New Index" });
    const d = diffCatalogue(base, next);
    expect(d).toEqual({ added: ["R_NEW"], removed: ["JD10"], suspended: ["R_75"], resumed: [] });
    expect(diffCatalogue(next, base).resumed).toEqual(["R_75"]);
  });

  it("does not report an already-unlisted instrument as removed again", () => {
    const before = base.map((i) => (i.apiSymbol === "JD10" ? { ...i, listed: false } : i));
    const after = base.filter((i) => i.apiSymbol !== "JD10");
    expect(diffCatalogue(before, after).removed).toEqual([]);
  });
});
