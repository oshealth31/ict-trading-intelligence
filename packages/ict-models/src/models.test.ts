import { describe, expect, it } from "vitest";
import { evaluateAll, toDerivStatus } from "./index";
import { ict2022, judasSwing, ote, powerOfThree, silverBullet, sweepMss, unicorn } from "./models";
import { STEP, analysis, bullishSequence, det, flatBars, input, mtf, pool } from "./fixtures";
import type { Bar } from "@ict/ict-engine";

const T0 = 1_790_000_000 - (1_790_000_000 % STEP);
const t = (i: number) => T0 + i * STEP;
const bars60 = flatBars(T0, 60);
const target = pool(104, "buy-side", t(10));
const statusOf = (r: { status: string }) => r.status;
const condOf = (r: { conditions: Array<{ id: string; result: string }> }, id: string) => r.conditions.find((c) => c.id === id)?.result;

describe("Liquidity Sweep + MSS", () => {
  const { sweep, mss, fvg } = bullishSequence(t);

  it("is a confirmed setup when every required condition passes, with a full plan", () => {
    const r = sweepMss.evaluate(input({ bars: bars60, dets: [sweep, mss, fvg], ctxDets: [target] }));
    expect(statusOf(r)).toBe("Confirmed setup");
    expect(r.direction).toBe("bullish");
    expect(r.plan!.entry.refined).toBe(99.8);
    expect(r.plan!.stop).toBeLessThan(98.5);
    expect(r.plan!.targets[0]).toMatchObject({ price: 104, source: "liquidity" });
    expect(r.plan!.rr).toBeGreaterThanOrEqual(2);
    expect(r.confirmedAt).toBe(t(45));
    expect(r.statisticallyValidated).toBe(false);
  });

  it("waits when nothing has happened", () => {
    expect(statusOf(sweepMss.evaluate(input({ bars: bars60, dets: [], ctxDets: [target] })))).toBe("Waiting for setup");
  });

  it("is a potential setup after the sweep alone (a sweep is not a reversal)", () => {
    const r = sweepMss.evaluate(input({ bars: bars60, dets: [sweep], ctxDets: [target] }));
    expect(statusOf(r)).toBe("Potential setup");
    expect(r.plan).toBeNull();
  });

  it("awaits confirmation after the MSS until an entry array exists", () => {
    expect(statusOf(sweepMss.evaluate(input({ bars: bars60, dets: [sweep, mss], ctxDets: [target] })))).toBe("Awaiting confirmation");
  });

  it("does not count an MSS without displacement when displacement is required", () => {
    const weak = bullishSequence(t, { displacement: false });
    expect(statusOf(sweepMss.evaluate(input({ bars: bars60, dets: [weak.sweep, weak.mss, weak.fvg], ctxDets: [target] })))).toBe("Potential setup");
    const relaxed = sweepMss.evaluate({ ...input({ bars: bars60, dets: [weak.sweep, weak.mss, weak.fvg], ctxDets: [target] }), config: { requireDisplacement: false } });
    expect(statusOf(relaxed)).toBe("Confirmed setup");
  });

  it("says NO TRADE without a higher-timeframe bias", () => {
    const r = sweepMss.evaluate(input({ bars: bars60, dets: [sweep, mss, fvg], ctxDets: [target], mtf: mtf("neutral") }));
    expect(statusOf(r)).toBe("No trade");
    expect(r.direction).toBeNull();
    expect(r.plan).toBeNull();
  });

  it("says NO TRADE when reward-to-risk is below the minimum", () => {
    const r = sweepMss.evaluate(input({ bars: bars60, dets: [sweep, mss, fvg], ctxDets: [pool(100.9, "buy-side", t(10))] }));
    expect(statusOf(r)).toBe("No trade");
    expect(condOf(r, "rr")).toBe("fail");
  });

  it("ignores detections confirmed after the last bar (no look-ahead)", () => {
    const future = { ...sweep, id: "future-sweep", confirmedAt: t(70), formedAt: t(70) };
    expect(statusOf(sweepMss.evaluate(input({ bars: bars60, dets: [future], ctxDets: [target] })))).toBe("Waiting for setup");
  });

  it("ignores a filled FVG as an entry", () => {
    const filled = { ...fvg, states: [{ state: "open", at: t(45) }, { state: "filled", at: t(50) }] };
    expect(statusOf(sweepMss.evaluate(input({ bars: bars60, dets: [sweep, mss, filled], ctxDets: [target] })))).toBe("Awaiting confirmation");
  });

  describe("lifecycle after confirmation", () => {
    const withAfter = (after: Array<Partial<Bar>>) => [...bars60.slice(0, 46), ...after.map((b, i) => ({ time: t(46 + i), open: 100.5, high: 100.7, low: 100.3, close: 100.5, ...b }))];

    it("becomes an active trade when price returns to the entry zone", () => {
      const r = sweepMss.evaluate(input({ bars: withAfter([{}, { low: 99.9 }, {}]), dets: [sweep, mss, fvg], ctxDets: [target] }));
      expect(statusOf(r)).toBe("Active trade");
    });

    it("reports target reached after entry", () => {
      const r = sweepMss.evaluate(input({ bars: withAfter([{ low: 99.9 }, { high: 104.2, close: 104 }]), dets: [sweep, mss, fvg], ctxDets: [target] }));
      expect(statusOf(r)).toBe("Target reached");
    });

    it("reports stop loss reached after entry", () => {
      const r = sweepMss.evaluate(input({ bars: withAfter([{ low: 99.9 }, { low: 98.2, close: 98.3 }]), dets: [sweep, mss, fvg], ctxDets: [target] }));
      expect(statusOf(r)).toBe("Stop loss reached");
    });

    it("assumes the stop first when stop and target share a bar", () => {
      const r = sweepMss.evaluate(input({ bars: withAfter([{ low: 99.9 }, { low: 98.2, high: 104.5 }]), dets: [sweep, mss, fvg], ctxDets: [target] }));
      expect(statusOf(r)).toBe("Stop loss reached");
    });

    it("is invalidated if the target is reached without a return to the entry", () => {
      const r = sweepMss.evaluate(input({ bars: withAfter([{ high: 104.2 }]), dets: [sweep, mss, fvg], ctxDets: [target] }));
      expect(statusOf(r)).toBe("Setup invalidated");
    });
  });
});

describe("ICT Silver Bullet", () => {
  // 2026-07-15, New York on EDT (UTC-4). 10:00 NY = 14:00 UTC.
  const at = (h: number, m: number) => Date.UTC(2026, 6, 15, h, m) / 1000;
  const barsTo = (end: number) => flatBars(end - 59 * STEP, 60);
  const seqIn = () => ({
    sweep: det("liquidity-sweep", { confirmedAt: at(14, 5), direction: "bullish", low: 98.5, high: 99, tags: { levelConcept: "swing-low", side: "sell-side" }, evidence: { rule: "f", params: {}, bars: [], measured: { level: 99 } } }),
    mss: det("mss", { confirmedAt: at(14, 15), direction: "bullish", low: 100.4, high: 100.4, tags: { withDisplacement: true } }),
    fvg: det("fvg", { confirmedAt: at(14, 15), formedAt: at(14, 5), direction: "bullish", low: 99.6, high: 100, tags: { ce: 99.8 } }),
  });

  it("confirms a setup formed inside the 10:00–11:00 window", () => {
    const s = seqIn();
    const r = silverBullet.evaluate(input({ bars: barsTo(at(14, 30)), dets: [s.sweep, s.mss, s.fvg], ctxDets: [pool(104, "buy-side", at(10, 0))] }));
    expect(condOf(r, "window")).toBe("pass");
    expect(statusOf(r)).toBe("Confirmed setup");
  });

  it("waits outside the windows and names the next one", () => {
    const r = silverBullet.evaluate(input({ bars: barsTo(at(17, 30)), dets: [], ctxDets: [] }));
    expect(statusOf(r)).toBe("Waiting for setup");
    expect(r.conditions.find((c) => c.id === "window")!.detail).toMatch(/14:00 NY/);
  });

  it("says NO TRADE when the window closed without an FVG", () => {
    const s = seqIn();
    const r = silverBullet.evaluate(input({ bars: barsTo(at(15, 30)), dets: [s.sweep, s.mss], ctxDets: [pool(104, "buy-side", at(10, 0))] }));
    expect(statusOf(r)).toBe("No trade");
  });

  it("does not apply to synthetic indices", () => {
    const r = silverBullet.evaluate(input({ bars: barsTo(at(14, 30)), dets: [], market: "deriv" }));
    expect(statusOf(r)).toBe("No trade");
    expect(r.conditions[0]!.detail).toMatch(/no sessions/);
  });
});

describe("ICT 2022 Model", () => {
  const draw = pool(104, "buy-side", t(5), "D");
  const higherBars = flatBars(T0, 60).map((b, i) => (i >= 46 ? { ...b, high: 101.5 } : b));

  it("needs external liquidity, not just any swing", () => {
    const s = bullishSequence(t, { levelConcept: "swing-low" });
    const r = ict2022.evaluate(input({ bars: higherBars, dets: [s.sweep, s.mss, s.fvg], ctxDets: [target], mtf: mtf("bullish", { draw }) }));
    expect(statusOf(r)).toBe("Waiting for setup");
  });

  it("confirms with a previous-day-low sweep and an FVG in the discount of the leg", () => {
    const s = bullishSequence(t, { levelConcept: "pdl" });
    const r = ict2022.evaluate(input({ bars: higherBars, dets: [s.sweep, s.mss, s.fvg], ctxDets: [target], mtf: mtf("bullish", { draw }) }));
    expect(condOf(r, "leg-pd")).toBe("pass");
    expect(statusOf(r)).toBe("Confirmed setup");
  });

  it("says NO TRADE when the FVG is in the premium of the leg", () => {
    const s = bullishSequence(t, { levelConcept: "pdl" });
    const r = ict2022.evaluate(input({ bars: bars60, dets: [s.sweep, s.mss, s.fvg], ctxDets: [target], mtf: mtf("bullish", { draw }) }));
    expect(condOf(r, "leg-pd")).toBe("fail");
    expect(statusOf(r)).toBe("No trade");
  });

  it("says NO TRADE without a draw on liquidity", () => {
    expect(statusOf(ict2022.evaluate(input({ bars: bars60, dets: [], mtf: mtf("bullish") })))).toBe("No trade");
  });
});

describe("ICT Judas Swing", () => {
  // London kill zone 02:00–05:00 NY = 06:00–09:00 UTC in July.
  const at = (h: number, m: number) => Date.UTC(2026, 6, 15, h, m) / 1000;
  const barsTo = (end: number) => flatBars(end - 59 * STEP, 60);
  const make = (levelConcept: string) => ({
    sweep: det("liquidity-sweep", { confirmedAt: at(7, 0), direction: "bullish", low: 98.5, high: 99, tags: { levelConcept, side: "sell-side" }, evidence: { rule: "f", params: {}, bars: [], measured: { level: 99 } } }),
    mss: det("mss", { confirmedAt: at(7, 10), direction: "bullish", low: 100.4, high: 100.4, tags: { withDisplacement: true } }),
    fvg: det("fvg", { confirmedAt: at(7, 10), formedAt: at(7, 0), direction: "bullish", low: 99.6, high: 100, tags: { ce: 99.8 } }),
  });

  it("confirms a false move below the Asian low followed by a bullish MSS", () => {
    const s = make("asia-low");
    const r = judasSwing.evaluate(input({ bars: barsTo(at(7, 30)), dets: [s.sweep, s.mss, s.fvg], ctxDets: [pool(104, "buy-side", at(1, 0))] }));
    expect(statusOf(r)).toBe("Confirmed setup");
  });

  it("is not triggered by a sweep of some other level", () => {
    const s = make("swing-low");
    const r = judasSwing.evaluate(input({ bars: barsTo(at(7, 30)), dets: [s.sweep, s.mss, s.fvg], ctxDets: [] }));
    expect(statusOf(r)).toBe("Waiting for setup");
  });

  it("says NO TRADE when the daily bias is neutral", () => {
    const r = judasSwing.evaluate(input({ bars: barsTo(at(7, 30)), dets: [], mtf: mtf("bullish", { daily: "neutral" }) }));
    expect(statusOf(r)).toBe("No trade");
  });
});

describe("ICT Unicorn", () => {
  const { sweep } = bullishSequence(t);
  const breaker = det("breaker", { confirmedAt: t(46), formedAt: t(30), direction: "bullish", low: 99.5, high: 100.2 });
  const fvg = det("fvg", { confirmedAt: t(47), formedAt: t(45), direction: "bullish", low: 99.7, high: 100.4, tags: { ce: 100.05 } });

  it("confirms when an FVG overlaps the breaker; the entry is the overlap", () => {
    const r = unicorn.evaluate(input({ bars: bars60, dets: [sweep, breaker, fvg], ctxDets: [target] }));
    expect(statusOf(r)).toBe("Confirmed setup");
    expect(r.plan!.entry).toMatchObject({ low: 99.7, high: 100.2 });
  });

  it("awaits confirmation with a breaker but no overlapping FVG", () => {
    expect(statusOf(unicorn.evaluate(input({ bars: bars60, dets: [sweep, breaker], ctxDets: [target] })))).toBe("Awaiting confirmation");
  });
});

describe("ICT Optimal Trade Entry", () => {
  const range = { high: 100, low: 95, highTime: t(30), lowTime: t(10), equilibrium: 97.5, zone: "discount" as const, position: 0.3, outside: null, legDirection: "bullish" as const, ote: { low: 96.05, high: 96.9, sweet: 96.475, for: "long" as const }, explanation: "" };
  const bos = det("bos", { confirmedAt: t(25), direction: "bullish", low: 99, high: 99 });
  const dipBars = flatBars(T0, 60, 98, 0.2).map((b, i) => (i === 40 ? { ...b, low: 96.6 } : b));
  const fvg = det("fvg", { confirmedAt: t(41), formedAt: t(39), direction: "bullish", low: 96.2, high: 96.8, tags: { ce: 96.5 } });
  const extra = { trend: "bullish" as const, lastStructure: bos, dealingRange: range };

  it("confirms a retracement into 62–79% with an FVG inside the zone", () => {
    const r = ote.evaluate(input({ bars: dipBars, dets: [bos, fvg], entryExtra: extra }));
    expect(statusOf(r)).toBe("Confirmed setup");
    expect(r.plan!.entry.refined).toBe(96.475);
    expect(r.plan!.targets.map((x) => x.label)).toEqual(["Leg high (0%)", "−27% extension", "−62% extension"]);
  });

  it("awaits confirmation before the pullback reaches the zone", () => {
    const r = ote.evaluate(input({ bars: flatBars(T0, 60, 98, 0.2), dets: [bos], entryExtra: extra }));
    expect(statusOf(r)).toBe("Awaiting confirmation");
  });

  it("says NO TRADE once price closes beyond the leg origin", () => {
    const broken = dipBars.map((b, i) => (i === 50 ? { ...b, low: 94.5, close: 94.8 } : b));
    expect(statusOf(ote.evaluate(input({ bars: broken, dets: [bos, fvg], entryExtra: extra })))).toBe("No trade");
  });
});

describe("ICT Power of Three", () => {
  const start = Date.UTC(2026, 6, 15, 8, 0) / 1000; // 04:00 NY, inside one Forex day
  const tt = (i: number) => start + i * STEP;
  const make = (dip: boolean, recover: boolean) =>
    flatBars(start, 60, 100.5, 0.2).map((b, i) => {
      if (i === 0) return { ...b, open: 100.2 };
      if (dip && i === 40) return { ...b, low: 98.4 };
      if (!recover && i === 59) return { ...b, close: 100.0 };
      return b;
    });
  const seq = () => ({
    sweep: det("liquidity-sweep", { confirmedAt: tt(40), direction: "bullish", low: 98.4, high: 99, tags: { levelConcept: "asia-low", side: "sell-side" }, evidence: { rule: "f", params: {}, bars: [], measured: { level: 99 } } }),
    mss: det("mss", { confirmedAt: tt(45), direction: "bullish", low: 100.4, high: 100.4, tags: { withDisplacement: true } }),
    fvg: det("fvg", { confirmedAt: tt(45), formedAt: tt(43), direction: "bullish", low: 99.6, high: 100, tags: { ce: 99.8 } }),
  });

  it("confirms manipulation below the daily open, then distribution above it", () => {
    const s = seq();
    const r = powerOfThree.evaluate(input({ bars: make(true, true), dets: [s.sweep, s.mss, s.fvg], ctxDets: [pool(104, "buy-side", start)] }));
    expect(statusOf(r)).toBe("Confirmed setup");
  });

  it("awaits confirmation while price is still below the daily open", () => {
    const s = seq();
    const r = powerOfThree.evaluate(input({ bars: make(true, false), dets: [s.sweep, s.mss, s.fvg], ctxDets: [pool(104, "buy-side", start)] }));
    expect(condOf(r, "open")).toBe("pending");
    expect(statusOf(r)).toBe("Awaiting confirmation");
  });
});

describe("all models", () => {
  it("evaluates all seven and lets a model be switched off", () => {
    const base = input({ bars: bars60, dets: [], ctxDets: [] });
    expect(evaluateAll(base)).toHaveLength(7);
    expect(evaluateAll(base, { unicorn: { enabled: false } }).map((r) => r.modelId)).not.toContain("unicorn");
  });

  it("never labels anything confirmed while a required condition is not passing", () => {
    const { sweep, mss, fvg } = bullishSequence(t);
    for (const dets of [[], [sweep], [sweep, mss], [sweep, mss, fvg]]) {
      for (const r of evaluateAll(input({ bars: bars60, dets, ctxDets: [target] }))) {
        if (["Confirmed setup", "Active trade", "Target reached", "Stop loss reached", "Setup invalidated"].includes(r.status)) {
          expect(r.conditions.filter((c) => c.required).every((c) => c.result === "pass"), `${r.modelId}`).toBe(true);
        }
      }
    }
  });

  it("maps to the three Deriv statuses", () => {
    expect(toDerivStatus("Potential setup")).toBe("Monitoring");
    expect(toDerivStatus("Confirmed setup")).toBe("Confirmed setup");
    expect(toDerivStatus("No trade")).toBe("No trade");
  });

  it("leaves validation status to the API (no placeholder note on synthetics)", () => {
    const r = sweepMss.evaluate(input({ bars: bars60, dets: [], market: "deriv" }));
    expect(r.statisticallyValidated).toBe(false);
    expect(r.notes.join(" ")).not.toMatch(/Stage E/);
  });

  it("uses analyses that are internally consistent", () => {
    expect(analysis("5M", bars60, []).asOf).toBe(t(59));
  });
});
