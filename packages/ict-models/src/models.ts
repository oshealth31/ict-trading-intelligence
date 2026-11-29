import { stateAt, tradingDay, type Detection, type Direction } from "@ict/ict-engine";
import { finish } from "./finish";
import { biasGate, cond, known, lookbackStart, makePlan, notApplicable, rrCondition, sweepMssEntry, type SequenceResult } from "./helpers";
import { DEFAULT_MODEL_CONFIG, type Condition, type ModelConfig, type ModelDefinition, type ModelInput, type TradePlan } from "./types";
import { fmtNy, windowState } from "./windows";

const cfgOf = (input: ModelInput): ModelConfig => ({ ...DEFAULT_MODEL_CONFIG, ...input.config });

/** Entry zone and refined price from an FVG (CE) or block (mean threshold). */
function zoneOf(d: Detection): { low: number; high: number; refined: number; source: string } {
  const refined = d.concept === "fvg" ? Number(d.tags.ce) : Number(d.tags.meanThreshold ?? (d.low + d.high) / 2);
  return { low: d.low, high: d.high, refined, source: `${d.concept === "fvg" ? "FVG CE" : d.concept === "order-block" ? "OB mean threshold" : "breaker mid"} (${d.timeframe})` };
}

/** Stop anchor: the extreme of the sweep (beyond the liquidity that was taken). */
const sweepExtreme = (s: Detection, dir: Direction) => (dir === "bullish" ? s.low : s.high);

function planFromSequence(input: ModelInput, dir: Direction, seq: SequenceResult, cfg: ModelConfig): TradePlan | null {
  if (!seq.entryArray || !seq.sweep) return null;
  return makePlan(input, dir, zoneOf(seq.entryArray), sweepExtreme(seq.sweep, dir), "Beyond the sweep extreme", cfg);
}

function zoneContext(input: ModelInput, dir: Direction | null): Condition {
  const r = input.context?.dealingRange;
  if (!r || !dir) return cond("pd", "Price in discount (longs) / premium (shorts)", "context", "pending", "No context dealing range.", [], false);
  const ok = !r.outside && ((dir === "bullish" && r.zone === "discount") || (dir === "bearish" && r.zone === "premium"));
  return cond("pd", "Price in discount (longs) / premium (shorts)", "context", ok ? "pass" : "fail", `Price is ${r.outside ? `${r.outside} the ${input.context!.timeframe} range` : `in ${r.zone} of the ${input.context!.timeframe} range`}.`, [], false);
}

// ---------------------------------------------------------------------------

export const sweepMss: ModelDefinition = {
  id: "sweep-mss",
  name: "Liquidity Sweep + MSS",
  summary: "Liquidity is taken against the higher-timeframe bias, then price shifts structure with displacement and leaves an entry array.",
  conditions: ["Higher-timeframe bias is bullish or bearish", "Opposite-side liquidity is swept (wick beyond, close back inside)", "A displacement MSS in the bias direction follows the sweep", "An unfilled FVG or order block from that move gives the entry", "Reward-to-risk to the first liquidity target meets your minimum"],
  invalidation: "A close beyond the sweep extreme, or the entry array being filled through before entry.",
  stopMethod: "Beyond the sweep extreme plus a small ATR buffer.",
  targetMethod: "Nearest untouched opposing liquidity (context, then entry timeframe), then the higher-timeframe draw on liquidity; R multiples only when no pool exists.",
  markets: ["forex", "deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const { condition: gate, direction } = biasGate(input);
    const conditions: Condition[] = [gate];
    let plan: TradePlan | null = null;
    let key = "sweep-mss:none";
    if (direction) {
      const seq = sweepMssEntry(input, direction, cfg, { since: lookbackStart(input.entryBars, cfg.lookbackBars) });
      conditions.push(...seq.conditions);
      plan = planFromSequence(input, direction, seq, cfg);
      conditions.push(rrCondition(plan, cfg));
      key = `sweep-mss:${seq.sweep?.id ?? "none"}`;
    }
    conditions.push(zoneContext(input, direction));
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

// ---------------------------------------------------------------------------

const SB_WINDOWS = ["sb-london", "sb-am", "sb-pm"];

export const silverBullet: ModelDefinition = {
  id: "silver-bullet",
  name: "ICT Silver Bullet",
  summary: "A one-hour window (03:00–04:00, 10:00–11:00, 14:00–15:00 New York) in which a liquidity raid is followed by displacement and an FVG entry.",
  conditions: ["Inside (or just after) a Silver Bullet window", "Higher-timeframe bias defined", "Liquidity swept from up to 60 minutes before the window", "Displacement MSS inside the window", "FVG formed inside the window, still unfilled", "Reward-to-risk meets your minimum"],
  invalidation: "The window closes without an FVG, or price closes beyond the sweep extreme.",
  stopMethod: "Beyond the sweep extreme plus a small ATR buffer.",
  targetMethod: "Nearest opposing liquidity, then the draw on liquidity.",
  markets: ["forex"],
  entryTimeframe: "1M–5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    if (input.market === "deriv") return finish(this, input, [notApplicable("deriv", "Silver Bullet windows are New York session times; synthetic indices have no sessions.")], null, null, "silver-bullet:na", this.invalidation);
    const cfg = cfgOf(input);
    const asOf = input.entry.asOf ?? 0;
    const states = SB_WINDOWS.map((id) => windowState(id, asOf));
    const cur = states.find((s) => s.inside) ?? states.sort((a, b) => b.end - a.end)[0]!;
    const next = Math.min(...states.map((s) => s.nextStart));
    const conditions: Condition[] = [];
    const recentlyClosed = !cur.inside && asOf - cur.end < 2 * 3600;
    conditions.push(
      cur.inside
        ? cond("window", "Silver Bullet window", "gate", "pass", `Inside ${cur.label}: ${fmtNy(cur.start)}–${fmtNy(cur.end)}.`)
        : recentlyClosed
          ? cond("window", "Silver Bullet window", "gate", "pass", `${cur.label} closed at ${fmtNy(cur.end)}; checking what formed inside it.`)
          : cond("window", "Silver Bullet window", "gate", "pending", `Outside the windows. Next starts ${fmtNy(next)}.`),
    );
    const { condition: gate, direction } = biasGate(input);
    conditions.push(gate);
    let plan: TradePlan | null = null;
    let key = `silver-bullet:${cur.start}`;
    if (direction && (cur.inside || recentlyClosed)) {
      const seq = sweepMssEntry(input, direction, cfg, { since: cur.start - 3600, until: cur.end, entryKinds: ["fvg"], mssMustBeInRange: true });
      // The FVG itself must have formed inside the window.
      const fvgIn = seq.entryArray && seq.entryArray.confirmedAt >= cur.start && seq.entryArray.confirmedAt < cur.end;
      if (seq.entryArray && !fvgIn) {
        const e = seq.conditions.find((c) => c.id === "entry")!;
        e.result = "pending";
        e.detail = "The available FVG formed outside the window.";
        seq.entryArray = null;
      }
      if (!cur.inside) {
        for (const c of seq.conditions) {
          if (c.result === "pending") {
            c.result = "fail";
            c.detail = `${c.detail} The window has closed.`;
          }
        }
      }
      conditions.push(...seq.conditions);
      plan = planFromSequence(input, direction, seq, cfg);
      conditions.push(rrCondition(plan, cfg));
      key = `silver-bullet:${cur.start}:${seq.sweep?.id ?? "none"}`;
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

// ---------------------------------------------------------------------------

const EXTERNAL = ["pdh", "pdl", "pwh", "pwl", "asia-high", "asia-low", "equal-highs", "equal-lows"];

export const ict2022: ModelDefinition = {
  id: "ict-2022",
  name: "ICT 2022 Mentorship Model",
  summary: "External liquidity (previous day/week, Asian range or equal highs/lows) is raided, displacement shifts structure, and the entry is an FVG in the discount (longs) or premium (shorts) of that displacement leg.",
  conditions: ["Higher-timeframe bias defined", "A draw on liquidity exists in the bias direction", "External liquidity swept (PDH/PDL, PWH/PWL, Asian range, equal highs/lows)", "Displacement MSS after the sweep", "Unfilled FVG from the displacement", "FVG entry sits in the discount (longs) / premium (shorts) of the displacement leg", "Reward-to-risk meets your minimum"],
  invalidation: "A close beyond the sweep extreme.",
  stopMethod: "Beyond the sweep extreme plus a small ATR buffer.",
  targetMethod: "Nearest opposing liquidity, then the higher-timeframe draw on liquidity.",
  markets: ["forex", "deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const { condition: gate, direction } = biasGate(input);
    const conditions: Condition[] = [gate];
    const draw = input.mtf?.drawOnLiquidity.target ?? null;
    conditions.push(draw ? cond("draw", "Draw on liquidity", "gate", "pass", input.mtf!.drawOnLiquidity.reason, [draw.id]) : cond("draw", "Draw on liquidity", "gate", input.mtf ? "fail" : "pending", input.mtf?.drawOnLiquidity.reason ?? "Multi-timeframe data not loaded."));
    let plan: TradePlan | null = null;
    let key = "ict-2022:none";
    if (direction) {
      const seq = sweepMssEntry(input, direction, cfg, { since: lookbackStart(input.entryBars, cfg.lookbackBars), sweepLevels: EXTERNAL, sweepLabel: "External liquidity swept", entryKinds: ["fvg"] });
      conditions.push(...seq.conditions);
      // Discount/premium of the displacement leg (sweep extreme → leg extreme so far).
      if (seq.entryArray && seq.sweep) {
        const after = input.entryBars.filter((b) => b.time >= seq.sweep!.confirmedAt);
        const legEnd = direction === "bullish" ? Math.max(...after.map((b) => b.high)) : Math.min(...after.map((b) => b.low));
        const legStart = sweepExtreme(seq.sweep, direction);
        const eq = (legStart + legEnd) / 2;
        const refined = zoneOf(seq.entryArray).refined;
        const ok = direction === "bullish" ? refined <= eq : refined >= eq;
        conditions.push(cond("leg-pd", `Entry in the ${direction === "bullish" ? "discount" : "premium"} of the leg`, "entry", ok ? "pass" : "fail", `Leg ${legStart}–${legEnd}, 50% at ${eq.toFixed(6)}; entry ${refined.toFixed(6)} is ${ok ? "on the right side" : "on the wrong side"}.`, [seq.entryArray.id]));
      } else {
        conditions.push(cond("leg-pd", `Entry in the ${direction === "bullish" ? "discount" : "premium"} of the leg`, "entry", "pending", "Needs the entry FVG."));
      }
      plan = planFromSequence(input, direction, seq, cfg);
      conditions.push(rrCondition(plan, cfg));
      key = `ict-2022:${seq.sweep?.id ?? "none"}`;
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

// ---------------------------------------------------------------------------

export const judasSwing: ModelDefinition = {
  id: "judas-swing",
  name: "ICT Judas Swing",
  summary: "Around the London or New York open, price makes a false move against the daily bias beyond the Asian range, then reverses with a structure shift.",
  conditions: ["Daily bias is bullish or bearish", "Inside (or just after) the London or New York kill zone", "False move beyond the Asian range against the bias (Asian high for bearish, Asian low for bullish)", "Displacement MSS back in the bias direction", "Unfilled FVG or order block for entry", "Reward-to-risk meets your minimum"],
  invalidation: "Price closes beyond the false-move extreme.",
  stopMethod: "Beyond the false-move (sweep) extreme plus a small ATR buffer.",
  targetMethod: "Opposite side of the Asian range / nearest opposing liquidity, then the draw on liquidity.",
  markets: ["forex"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    if (input.market === "deriv") return finish(this, input, [notApplicable("deriv", "The Judas Swing depends on the Asian range and session opens, which synthetic indices do not have.")], null, null, "judas:na", this.invalidation);
    const cfg = cfgOf(input);
    const daily = input.mtf?.views.find((v) => v.timeframe === "D");
    const direction: Direction | null = daily && daily.bias !== "neutral" ? daily.bias : null;
    const conditions: Condition[] = [
      !input.mtf ? cond("daily-bias", "Daily bias", "gate", "pending", "Multi-timeframe data not loaded.") : direction ? cond("daily-bias", "Daily bias", "gate", "pass", daily!.reason) : cond("daily-bias", "Daily bias", "gate", "fail", "Daily structure has no direction."),
    ];
    const asOf = input.entry.asOf ?? 0;
    const zones = ["kz-london", "kz-ny"].map((id) => windowState(id, asOf));
    const cur = zones.find((z) => z.inside) ?? zones.sort((a, b) => b.end - a.end)[0]!;
    const recentlyClosed = !cur.inside && asOf - cur.end < 2 * 3600;
    conditions.push(
      cur.inside || recentlyClosed
        ? cond("killzone", "London / New York kill zone", "gate", "pass", `${cur.label} ${fmtNy(cur.start)}–${fmtNy(cur.end)}${cur.inside ? "" : " (just closed)"}.`)
        : cond("killzone", "London / New York kill zone", "gate", "pending", `Outside the kill zones. Next starts ${fmtNy(Math.min(...zones.map((z) => z.nextStart)))}.`),
    );
    let plan: TradePlan | null = null;
    let key = `judas:${cur.start}`;
    if (direction && (cur.inside || recentlyClosed)) {
      const seq = sweepMssEntry(input, direction, cfg, {
        since: cur.start - 3600,
        until: cur.end,
        sweepLevels: [direction === "bullish" ? "asia-low" : "asia-high"],
        sweepLabel: `False move beyond the Asian ${direction === "bullish" ? "low" : "high"}`,
      });
      if (!cur.inside) for (const c of seq.conditions) if (c.result === "pending" && c.id === "sweep") ((c.result = "fail"), (c.detail += " The kill zone has closed."));
      conditions.push(...seq.conditions);
      plan = planFromSequence(input, direction, seq, cfg);
      conditions.push(rrCondition(plan, cfg));
      key = `judas:${cur.start}:${seq.sweep?.id ?? "none"}`;
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

// ---------------------------------------------------------------------------

export const unicorn: ModelDefinition = {
  id: "unicorn",
  name: "ICT Unicorn Model",
  summary: "After a liquidity sweep, a failed order block becomes a breaker, and an FVG overlaps it. The overlap is the entry.",
  conditions: ["Higher-timeframe bias defined", "Liquidity swept against the bias", "A breaker block in the bias direction forms after the sweep", "An unfilled FVG in the same direction overlaps the breaker", "Reward-to-risk meets your minimum"],
  invalidation: "A close through the far side of the breaker.",
  stopMethod: "Beyond the sweep extreme plus a small ATR buffer.",
  targetMethod: "Nearest opposing liquidity, then the draw on liquidity.",
  markets: ["forex", "deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const { condition: gate, direction } = biasGate(input);
    const conditions: Condition[] = [gate];
    let plan: TradePlan | null = null;
    let key = "unicorn:none";
    if (direction) {
      const dets = known(input.entry);
      const asOf = input.entry.asOf ?? 0;
      const since = lookbackStart(input.entryBars, cfg.lookbackBars);
      const sweep = dets.filter((d) => d.concept === "liquidity-sweep" && d.direction === direction && d.confirmedAt >= since).at(-1) ?? null;
      conditions.push(sweep ? cond("sweep", "Liquidity swept", "trigger", "pass", sweep.explanation, [sweep.id]) : cond("sweep", "Liquidity swept", "trigger", "pending", "No sweep against the bias in the search window."));
      const breaker = sweep ? dets.filter((d) => d.concept === "breaker" && d.direction === direction && d.confirmedAt >= sweep.confirmedAt && stateAt(d, asOf) === "active").at(-1) ?? null : null;
      conditions.push(breaker ? cond("breaker", "Breaker block in the bias direction", "structure", "pass", breaker.explanation, [breaker.id]) : cond("breaker", "Breaker block in the bias direction", "structure", "pending", sweep ? "No breaker has formed since the sweep." : "Needs the sweep first."));
      let overlap: { fvg: Detection; low: number; high: number } | null = null;
      if (breaker) {
        for (const f of dets.filter((d) => d.concept === "fvg" && d.direction === direction && d.formedAt >= sweep!.formedAt && !["filled", "inverted"].includes(stateAt(d, asOf) ?? ""))) {
          const lo = Math.max(f.low, breaker.low);
          const hi = Math.min(f.high, breaker.high);
          if (hi > lo) overlap = { fvg: f, low: lo, high: hi };
        }
      }
      conditions.push(overlap ? cond("overlap", "FVG overlapping the breaker", "entry", "pass", `Overlap ${overlap.low}–${overlap.high}.`, [overlap.fvg.id]) : cond("overlap", "FVG overlapping the breaker", "entry", "pending", breaker ? "No unfilled FVG overlaps the breaker yet." : "Needs the breaker first."));
      if (overlap && sweep) plan = makePlan(input, direction, { low: overlap.low, high: overlap.high, refined: (overlap.low + overlap.high) / 2, source: "Breaker/FVG overlap midpoint" }, sweepExtreme(sweep, direction), "Beyond the sweep extreme", cfg);
      conditions.push(rrCondition(plan, cfg));
      key = `unicorn:${sweep?.id ?? "none"}`;
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

// ---------------------------------------------------------------------------

export const ote: ModelDefinition = {
  id: "ote",
  name: "ICT Optimal Trade Entry",
  summary: "After a displacement leg in the bias direction, price retraces into the 62–79% zone of that leg, ideally into an FVG or order block.",
  conditions: ["Higher-timeframe bias defined", "Latest leg on the setup timeframe runs in the bias direction with a confirmed break", "Price has retraced into the 62–79% OTE zone without passing 100%", "An FVG or order block overlaps the OTE zone", "Reward-to-risk meets your minimum"],
  invalidation: "Price retraces beyond 100% of the leg (its origin).",
  stopMethod: "Beyond the leg origin (100%) plus a small ATR buffer.",
  targetMethod: "The leg extreme (0%), then the −27% and −62% extensions.",
  markets: ["forex", "deriv"],
  entryTimeframe: "15M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const { condition: gate, direction } = biasGate(input);
    const conditions: Condition[] = [gate];
    let plan: TradePlan | null = null;
    const r = input.entry.dealingRange;
    const key = `ote:${r ? `${r.lowTime}-${r.highTime}` : "none"}`;
    if (direction) {
      const legOk = r && r.legDirection === direction && input.entry.trend === direction;
      conditions.push(
        !r
          ? cond("leg", "Leg in the bias direction", "structure", "pending", "No dealing range on the setup timeframe yet.")
          : legOk
            ? cond("leg", "Leg in the bias direction", "structure", "pass", `${direction} leg ${r.low}–${r.high} with a ${input.entry.lastStructure?.concept.toUpperCase()} in that direction.`, input.entry.lastStructure ? [input.entry.lastStructure.id] : [])
            : cond("leg", "Leg in the bias direction", "structure", "pending", `Latest leg is ${r.legDirection}; trend ${input.entry.trend ?? "undefined"}.`),
      );
      if (r && legOk) {
        const legEndTime = direction === "bullish" ? r.highTime : r.lowTime;
        const after = input.entryBars.filter((b) => b.time > legEndTime);
        const reached = after.some((b) => (direction === "bullish" ? b.low <= r.ote.high : b.high >= r.ote.low));
        const broken = after.some((b) => (direction === "bullish" ? b.close < r.low : b.close > r.high));
        conditions.push(
          broken
            ? cond("retrace", "Retracement into OTE (62–79%)", "trigger", "fail", "Price closed beyond the leg origin: the leg is invalid.")
            : reached
              ? cond("retrace", "Retracement into OTE (62–79%)", "trigger", "pass", `Traded into ${r.ote.low.toFixed(6)}–${r.ote.high.toFixed(6)} (70.5% at ${r.ote.sweet.toFixed(6)}).`)
              : cond("retrace", "Retracement into OTE (62–79%)", "trigger", "pending", `Waiting for a pullback to ${r.ote.low.toFixed(6)}–${r.ote.high.toFixed(6)}.`),
        );
        const asOf = input.entry.asOf ?? 0;
        const conf = known(input.entry).filter((d) => (d.concept === "fvg" || d.concept === "order-block") && d.direction === direction && !["filled", "inverted", "invalidated"].includes(stateAt(d, asOf) ?? "") && Math.min(d.high, r.ote.high) > Math.max(d.low, r.ote.low)).at(-1);
        conditions.push(conf ? cond("confluence", "FVG / order block inside OTE", "entry", "pass", conf.explanation, [conf.id]) : cond("confluence", "FVG / order block inside OTE", "entry", "pending", "No unfilled FVG or order block overlaps the OTE zone."));
        if (conf) {
          const size = r.high - r.low;
          const origin = direction === "bullish" ? r.low : r.high;
          plan = makePlan(input, direction, { low: r.ote.low, high: r.ote.high, refined: r.ote.sweet, source: "OTE 70.5%" }, origin, "Beyond the leg origin (100%)", cfg);
          plan.targets =
            direction === "bullish"
              ? [{ price: r.high, label: "Leg high (0%)", source: "range" }, { price: r.high + 0.27 * size, label: "−27% extension", source: "extension" }, { price: r.high + 0.62 * size, label: "−62% extension", source: "extension" }]
              : [{ price: r.low, label: "Leg low (0%)", source: "range" }, { price: r.low - 0.27 * size, label: "−27% extension", source: "extension" }, { price: r.low - 0.62 * size, label: "−62% extension", source: "extension" }];
          const risk = Math.abs(plan.entry.refined - plan.stop);
          plan.rr = risk > 0 ? Math.round((Math.abs(plan.targets[0]!.price - plan.entry.refined) / risk) * 100) / 100 : null;
        }
      } else {
        conditions.push(cond("retrace", "Retracement into OTE (62–79%)", "trigger", "pending", "Needs a leg in the bias direction."));
        conditions.push(cond("confluence", "FVG / order block inside OTE", "entry", "pending", "Needs the OTE zone."));
      }
      conditions.push(rrCondition(plan, cfg));
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

// ---------------------------------------------------------------------------

export const powerOfThree: ModelDefinition = {
  id: "power-of-three",
  name: "ICT Power of Three (AMD)",
  summary: "The day accumulates, then manipulates against the daily bias (beyond the daily open, taking liquidity), then distributes in the bias direction.",
  conditions: ["Daily bias is bullish or bearish", "Manipulation: price trades beyond the daily open against the bias and sweeps liquidity", "Distribution begins: displacement MSS in the bias direction", "Price is back on the bias side of the daily open", "Unfilled FVG or order block for entry", "Reward-to-risk meets your minimum"],
  invalidation: "Price closes beyond the manipulation extreme.",
  stopMethod: "Beyond the manipulation (sweep) extreme plus a small ATR buffer.",
  targetMethod: "Nearest opposing liquidity (e.g. previous day high/low), then the draw on liquidity.",
  markets: ["forex", "deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "15M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const daily = input.mtf?.views.find((v) => v.timeframe === "D");
    const direction: Direction | null = daily && daily.bias !== "neutral" ? daily.bias : null;
    const conditions: Condition[] = [
      !input.mtf ? cond("daily-bias", "Daily bias", "gate", "pending", "Multi-timeframe data not loaded.") : direction ? cond("daily-bias", "Daily bias", "gate", "pass", daily!.reason) : cond("daily-bias", "Daily bias", "gate", "fail", "Daily structure has no direction."),
    ];
    let plan: TradePlan | null = null;
    const bars = input.entryBars;
    const conv = input.market === "forex" ? "forex-ny-17" : "utc";
    const today = bars.length ? tradingDay(bars.at(-1)!.time, conv) : null;
    const dayBars = today === null ? [] : bars.filter((b) => tradingDay(b.time, conv) === today);
    const dayOpen = dayBars[0]?.open;
    const key = `po3:${today ?? "none"}`;
    if (direction && dayOpen !== undefined) {
      const manipulated = dayBars.some((b) => (direction === "bullish" ? b.low < dayOpen : b.high > dayOpen));
      const seq = sweepMssEntry(input, direction, cfg, { since: dayBars[0]!.time, sweepLabel: "Manipulation: liquidity swept against the bias" });
      const sweepCond = seq.conditions.find((c) => c.id === "sweep")!;
      if (sweepCond.result === "pass" && !manipulated) {
        sweepCond.result = "pending";
        sweepCond.detail = `Sweep found, but price has not traded ${direction === "bullish" ? "below" : "above"} the daily open (${dayOpen}).`;
      }
      conditions.push(seq.conditions[0]!, seq.conditions[1]!);
      const last = bars.at(-1)!;
      const backOk = direction === "bullish" ? last.close > dayOpen : last.close < dayOpen;
      conditions.push(backOk ? cond("open", "Back on the bias side of the daily open", "structure", "pass", `Close ${last.close} vs daily open ${dayOpen}.`) : cond("open", "Back on the bias side of the daily open", "structure", "pending", `Close ${last.close} is still on the manipulation side of the daily open ${dayOpen}.`));
      conditions.push(seq.conditions[2]!);
      plan = sweepCond.result === "pass" ? planFromSequence(input, direction, seq, cfg) : null;
      conditions.push(rrCondition(plan, cfg));
    } else if (direction) {
      conditions.push(cond("sweep", "Manipulation: liquidity swept against the bias", "trigger", "pending", "No bars for the current trading day yet."));
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

export const MODELS: ModelDefinition[] = [silverBullet, ict2022, judasSwing, unicorn, ote, powerOfThree, sweepMss];
