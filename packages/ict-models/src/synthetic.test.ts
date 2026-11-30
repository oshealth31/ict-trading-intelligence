import { describe, expect, it } from "vitest";
import { STEP, analysis, det, flatBars, input, mtf, pool } from "./fixtures";
import { displacementFvg, obRetest, postSpike, silverBulletUtc, spikeSideOf, strategiesFor, structureContinuation, SYNTHETIC_STRATEGIES, syntheticModelConfig } from "./synthetic";
import { ALL_MODELS, toDerivStatus } from "./index";

const T0 = 1_790_000_000 - (1_790_000_000 % 86400); // UTC midnight
const t = (i: number) => T0 + i * STEP;
const bars60 = flatBars(T0, 60);
const target = pool(104, "buy-side", t(10));
const syn = (symbol: string, family: string) => ({ symbol, family });

describe("synthetic strategy library (Deriv Stage E)", () => {
  it("has nine strategies, two of them evaluated only", () => {
    expect(SYNTHETIC_STRATEGIES).toHaveLength(9);
    expect(SYNTHETIC_STRATEGIES.filter((s) => s.role === "evaluate-only").map((s) => s.model.id)).toEqual(["ict-2022", "silver-bullet-utc"]);
    expect(new Set(ALL_MODELS.map((m) => m.id)).size).toBe(ALL_MODELS.length);
  });

  it("picks strategies by family", () => {
    const boom = strategiesFor("boom-crash");
    expect(boom.applicable.map((s) => s.model.id)).toContain("post-spike");
    expect(boom.excluded.map((e) => e.strategy.model.id)).toEqual(["displacement-fvg", "unicorn"]);
    const vol = strategiesFor("volatility");
    expect(vol.applicable.map((s) => s.model.id)).not.toContain("post-spike");
    expect(vol.applicable).toHaveLength(8);
  });

  it("widens stops on spike and jump indices", () => {
    expect(syntheticModelConfig("boom-crash").stopBufferAtr).toBeGreaterThan(syntheticModelConfig("volatility").stopBufferAtr!);
    expect(spikeSideOf("BOOM1000", "boom-crash")).toBe("up");
    expect(spikeSideOf("CRASH500", "boom-crash")).toBe("down");
    expect(spikeSideOf("JD25", "jump")).toBe("both");
    expect(spikeSideOf("R_75", "volatility")).toBeNull();
  });
});

describe("Structure continuation", () => {
  const bos = det("bos", { confirmedAt: t(45), formedAt: t(40), direction: "bullish", low: 100.4, high: 100.4, tags: { withDisplacement: true, brokenSwingTime: t(38), legExtremePrice: 99 } });
  const fvg = det("fvg", { confirmedAt: t(44), formedAt: t(42), direction: "bullish", low: 99.6, high: 100, tags: { ce: 99.8 } });

  it("confirms a pullback entry after a with-trend break, stop beyond the protected swing", () => {
    const r = structureContinuation.evaluate({ ...input({ bars: bars60, dets: [bos, fvg], ctxDets: [target], market: "deriv" }), config: syntheticModelConfig("volatility") });
    expect(r.status).toBe("Confirmed setup");
    expect(r.plan!.entry.refined).toBe(99.8);
    expect(r.plan!.stop).toBeLessThan(99);
  });

  it("does not use a spike-driven break", () => {
    const spiky = { ...bos, tags: { ...bos.tags, spikeDriven: true } };
    expect(structureContinuation.evaluate(input({ bars: bars60, dets: [spiky, fvg], ctxDets: [target], market: "deriv" })).status).toBe("Waiting for setup");
  });

  it("is no trade without a higher-timeframe bias", () => {
    expect(structureContinuation.evaluate(input({ bars: bars60, dets: [bos, fvg], ctxDets: [target], market: "deriv", mtf: mtf("neutral") })).status).toBe("No trade");
  });
});

describe("Displacement + FVG", () => {
  const disp = det("displacement", { confirmedAt: t(43), formedAt: t(43), direction: "bullish", low: 99.4, high: 100.6 });
  const fvg = det("fvg", { confirmedAt: t(44), formedAt: t(42), direction: "bullish", low: 99.6, high: 100, tags: { ce: 99.8 }, evidence: { rule: "f", params: {}, bars: [t(42), t(43), t(44)] } });

  it("enters at the gap's midpoint with the stop beyond the displacement candle", () => {
    const r = displacementFvg.evaluate(input({ bars: bars60, dets: [disp, fvg], ctxDets: [target], market: "deriv" }));
    expect(r.status).toBe("Confirmed setup");
    expect(r.plan!.stop).toBeLessThan(99.4);
  });

  it("is no trade once the gap is filled", () => {
    const filled = { ...fvg, states: [...fvg.states, { state: "filled", at: t(50) }] };
    expect(displacementFvg.evaluate(input({ bars: bars60, dets: [disp, filled], ctxDets: [target], market: "deriv" })).status).toBe("No trade");
  });
});

describe("Order-block retest", () => {
  const ob = det("order-block", { confirmedAt: t(45), formedAt: t(41), direction: "bullish", low: 99.5, high: 100, tags: { meanThreshold: 99.75 } });

  it("confirms an active block and goes to no trade once it is closed through", () => {
    expect(obRetest.evaluate(input({ bars: bars60, dets: [ob], ctxDets: [target], market: "deriv" })).status).toBe("Confirmed setup");
    const broken = { ...ob, states: [...ob.states, { state: "invalidated", at: t(50) }] };
    expect(obRetest.evaluate(input({ bars: bars60, dets: [broken], ctxDets: [target], market: "deriv" })).status).toBe("No trade");
  });
});

describe("Post-spike structure", () => {
  // A Boom spike (bullish, spike-driven), then a bearish shift and a bearish FVG.
  const bars = flatBars(T0, 60).map((b, i) => (i === 40 ? { ...b, high: 106, close: 105.8 } : b));
  const spike = det("displacement", { confirmedAt: t(40), formedAt: t(40), direction: "bullish", low: 100.3, high: 106, tags: { spikeDriven: true } });
  const shift = det("mss", { confirmedAt: t(48), direction: "bearish", low: 100.2, high: 100.2, tags: { withDisplacement: true } });
  const fvg = det("fvg", { confirmedAt: t(48), formedAt: t(46), direction: "bearish", low: 100.6, high: 101, tags: { ce: 100.8 } });
  const below = pool(80, "sell-side", t(10));
  const boom = (dets: ReturnType<typeof det>[], ctx = below) => ({ ...input({ bars, dets, ctxDets: [ctx], market: "deriv", mtf: mtf("bullish") }), config: syntheticModelConfig("boom-crash"), synthetic: syn("BOOM1000", "boom-crash") });

  it("only sells on a Boom index, after the spike and a bearish shift, with a wide stop", () => {
    const r = postSpike.evaluate(boom([spike, shift, fvg]));
    expect(toDerivStatus(r.status)).toBe("Confirmed setup");
    expect(r.direction).toBe("bearish");
    expect(r.plan!.stop).toBeGreaterThan(106);
    expect(r.notes.join(" ")).toMatch(/never predicted/);
  });

  it("is no trade when the wide spike stop leaves too little reward", () => {
    const r = postSpike.evaluate(boom([spike, shift, fvg], pool(95, "sell-side", t(10))));
    expect(r.status).toBe("No trade");
    expect(r.conditions.find((c) => c.id === "rr")!.result).toBe("fail");
  });

  it("ignores a bullish shift on a Boom index (that would be trading towards the next spike)", () => {
    const up = { ...shift, direction: "bullish" as const };
    expect(postSpike.evaluate(boom([spike, up, { ...fvg, direction: "bullish" }])).status).not.toBe("Confirmed setup");
  });

  it("waits when no spike has happened, and does not apply to other families", () => {
    expect(postSpike.evaluate(boom([shift, fvg])).status).toBe("Waiting for setup");
    expect(postSpike.evaluate({ ...input({ bars, dets: [spike, shift, fvg], market: "deriv" }), synthetic: syn("R_75", "volatility") }).status).toBe("No trade");
  });

  it("never sees a spike that is after the last analysed bar", () => {
    const late = { ...spike, confirmedAt: t(70), formedAt: t(70) };
    expect(postSpike.evaluate(boom([late, shift, fvg])).status).toBe("Waiting for setup");
  });
});

describe("Silver Bullet (UTC window)", () => {
  it("waits outside 15:00–16:00 UTC", () => {
    const r = silverBulletUtc.evaluate(input({ bars: bars60, dets: [], market: "deriv" }));
    expect(r.conditions[0]!.result).toBe("pending");
  });

  it("runs the sequence inside the window", () => {
    const start = T0 + 15 * 3600;
    const bars = flatBars(start - 3600, 20);
    const ti = (i: number) => start - 3600 + i * STEP;
    const sweep = det("liquidity-sweep", { confirmedAt: ti(13), direction: "bullish", low: 98.5, high: 99, tags: { levelConcept: "swing-low", side: "sell-side" }, evidence: { rule: "f", params: {}, bars: [], measured: { level: 99 } } });
    const mss = det("mss", { confirmedAt: ti(15), direction: "bullish", low: 100.4, high: 100.4, tags: { withDisplacement: true } });
    const fvg = det("fvg", { confirmedAt: ti(15), formedAt: ti(14), direction: "bullish", low: 99.6, high: 100, tags: { ce: 99.8 } });
    const r = silverBulletUtc.evaluate({ market: "deriv", entry: analysis("5M", bars, [sweep, mss, fvg]), entryBars: bars, context: analysis("1H", bars, [pool(104, "buy-side", ti(1))]), mtf: mtf("bullish") });
    expect(r.conditions[0]!.result).toBe("pass");
    expect(r.status).toBe("Confirmed setup");
  });
});

describe("Boom/Crash direction rule (all strategies)", () => {
  const ob = (direction: "bullish" | "bearish") =>
    det("order-block", { confirmedAt: t(45), formedAt: t(41), direction, low: direction === "bullish" ? 99.5 : 101, high: direction === "bullish" ? 100 : 101.5, tags: { meanThreshold: direction === "bullish" ? 99.75 : 101.25 } });
  const retest = SYNTHETIC_STRATEGIES.find((s) => s.model.id === "ob-retest")!.model;
  const run = (symbol: string, family: string, dir: "bullish" | "bearish") =>
    retest.evaluate({ ...input({ bars: bars60, dets: [ob(dir)], ctxDets: [pool(104, "buy-side", t(10)), pool(95, "sell-side", t(10))], market: "deriv", mtf: mtf(dir) }), synthetic: syn(symbol, family) });

  it("turns a buy on Boom and a sell on Crash into No trade, with the reason", () => {
    const boomBuy = run("BOOM500", "boom-crash", "bullish");
    expect(boomBuy.status).toBe("No trade");
    expect(boomBuy.plan).toBeNull();
    expect(boomBuy.conditions[0]).toMatchObject({ id: "drift", result: "fail" });
    expect(boomBuy.reasonsAgainst.join(" ")).toMatch(/sells only/);
    expect(run("CRASH500", "boom-crash", "bearish").status).toBe("No trade");
  });

  it("keeps sells on Boom, buys on Crash, and leaves other families alone", () => {
    expect(run("BOOM500", "boom-crash", "bearish").conditions[0]).toMatchObject({ id: "drift", result: "pass" });
    expect(run("CRASH500", "boom-crash", "bullish").status).not.toBe("No trade");
    const vol = run("R_75", "volatility", "bullish");
    expect(vol.conditions.some((c) => c.id === "drift")).toBe(false);
    expect(vol.status).not.toBe("No trade");
  });
});
