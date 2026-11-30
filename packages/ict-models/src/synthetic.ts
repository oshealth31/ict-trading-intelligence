import { stateAt, type Detection, type Direction } from "@ict/ict-engine";
import { finish } from "./finish";
import { biasGate, cond, known, lookbackStart, makePlan, rrCondition, summarise, sweepMssEntry } from "./helpers";
import { ict2022, ote, sweepMss, unicorn } from "./models";
import { DEFAULT_MODEL_CONFIG, type Condition, type ModelConfig, type ModelDefinition, type ModelId, type ModelInput, type TradePlan } from "./types";

/**
 * Deriv Stage E: the synthetic strategy library.
 *
 * Nine strategies. Seven may issue a recommendation on an index, but only
 * after their own backtest on that index validates them. Two (ICT 2022 and
 * Silver Bullet on a UTC window) are evaluated only: they run, show their
 * checklist and are backtested, but never recommend on synthetics.
 *
 * Nothing here predicts when a spike or jump will happen. Post-spike
 * structure only reacts to structure that formed after one.
 */

const cfgOf = (input: ModelInput): ModelConfig => ({ ...DEFAULT_MODEL_CONFIG, ...input.config });
const DEAD = ["filled", "inverted", "invalidated", "mitigated"];

function zoneOf(d: Detection) {
  const refined = d.concept === "fvg" ? Number(d.tags.ce) : Number(d.tags.meanThreshold ?? (d.low + d.high) / 2);
  return { low: d.low, high: d.high, refined, source: `${d.concept === "fvg" ? "FVG CE" : "OB mean threshold"} (${d.timeframe})` };
}

/** Latest unfilled FVG (preferred) or active order block in the direction, formed at or after `since`. */
function entryArrayAfter(input: ModelInput, direction: Direction, since: number): Detection | null {
  const asOf = input.entry.asOf ?? 0;
  const arrays = known(input.entry).filter((d) => (d.concept === "fvg" || d.concept === "order-block") && d.direction === direction && d.formedAt >= since && !DEAD.includes(stateAt(d, asOf) ?? ""));
  return arrays.filter((d) => d.concept === "fvg").at(-1) ?? arrays.at(-1) ?? null;
}

// ---------------------------------------------------------------------------

export const structureContinuation: ModelDefinition = {
  id: "structure-continuation",
  name: "Structure continuation",
  summary: "In an established trend, a break of structure in the trend direction leaves an FVG or order block; the entry is a pullback into it.",
  conditions: ["Higher-timeframe bias is bullish or bearish", "A break of structure in the bias direction (not spike-driven)", "The break came with displacement", "An unfilled FVG or active order block from that leg gives the entry", "Reward-to-risk meets your minimum"],
  invalidation: "A close beyond the protected swing the break started from.",
  stopMethod: "Beyond the protected swing (the leg's start) plus the family's ATR buffer.",
  targetMethod: "Nearest untouched liquidity in the trend direction, then the higher-timeframe draw; R multiples only when no level exists.",
  markets: ["deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const { condition: gate, direction } = biasGate(input);
    const conditions: Condition[] = [gate];
    let plan: TradePlan | null = null;
    let key = "structure-continuation:none";
    if (direction) {
      const since = lookbackStart(input.entryBars, cfg.lookbackBars);
      const bos = known(input.entry).filter((d) => d.concept === "bos" && d.direction === direction && d.confirmedAt >= since).at(-1) ?? null;
      conditions.push(bos ? cond("bos", "Break of structure with the trend", "trigger", "pass", bos.explanation, [bos.id]) : cond("bos", "Break of structure with the trend", "trigger", "pending", `No ${direction} break of structure in the last ${cfg.lookbackBars} bars.`));
      if (bos) {
        const disp = bos.tags.withDisplacement === true;
        conditions.push(cond("disp", "Break came with displacement", "structure", disp || !cfg.requireDisplacement ? "pass" : "fail", disp ? "The breaking leg contained a displacement candle." : "The break had no displacement candle.", [bos.id]));
        const arr = entryArrayAfter(input, direction, Number(bos.tags.brokenSwingTime ?? bos.formedAt));
        conditions.push(arr ? cond("entry", "Entry array (FVG / order block)", "entry", "pass", arr.explanation, [arr.id]) : cond("entry", "Entry array (FVG / order block)", "entry", "pending", "No unfilled FVG or active block left by the breaking leg."));
        if (arr) plan = makePlan(input, direction, zoneOf(arr), Number(bos.tags.legExtremePrice), "Beyond the protected swing", cfg);
        key = `structure-continuation:${bos.id}`;
      } else {
        conditions.push(cond("disp", "Break came with displacement", "structure", "pending", "Needs the break first."));
        conditions.push(cond("entry", "Entry array (FVG / order block)", "entry", "pending", "Needs the break first."));
      }
      conditions.push(rrCondition(plan, cfg));
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

export const displacementFvg: ModelDefinition = {
  id: "displacement-fvg",
  name: "Displacement + FVG",
  summary: "A displacement candle in the bias direction leaves a fair value gap; the entry is the gap's midpoint (CE).",
  conditions: ["Higher-timeframe bias is bullish or bearish", "A displacement candle in the bias direction (not spike-driven)", "It left a fair value gap that is still unfilled", "Reward-to-risk meets your minimum"],
  invalidation: "The gap is filled through, or price closes beyond the displacement candle's far extreme.",
  stopMethod: "Beyond the displacement candle's far extreme plus the family's ATR buffer.",
  targetMethod: "Nearest untouched liquidity in the bias direction, then the higher-timeframe draw.",
  markets: ["deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const { condition: gate, direction } = biasGate(input);
    const conditions: Condition[] = [gate];
    let plan: TradePlan | null = null;
    let key = "displacement-fvg:none";
    if (direction) {
      const since = lookbackStart(input.entryBars, cfg.lookbackBars);
      const dets = known(input.entry);
      const disp = dets.filter((d) => d.concept === "displacement" && d.direction === direction && d.confirmedAt >= since).at(-1) ?? null;
      conditions.push(disp ? cond("disp", "Displacement candle", "trigger", "pass", disp.explanation, [disp.id]) : cond("disp", "Displacement candle", "trigger", "pending", `No ${direction} displacement in the last ${cfg.lookbackBars} bars.`));
      const asOf = input.entry.asOf ?? 0;
      // The gap whose middle candle is the displacement candle.
      const fvg = disp ? (dets.find((d) => d.concept === "fvg" && d.direction === direction && d.evidence.bars[1] === disp.formedAt) ?? null) : null;
      const open = fvg && !DEAD.includes(stateAt(fvg, asOf) ?? "");
      conditions.push(
        !disp
          ? cond("entry", "Unfilled FVG from the displacement", "entry", "pending", "Needs the displacement first.")
          : fvg && open
            ? cond("entry", "Unfilled FVG from the displacement", "entry", "pass", fvg.explanation, [fvg.id])
            : cond("entry", "Unfilled FVG from the displacement", "entry", fvg ? "fail" : "pending", fvg ? `The gap is already ${stateAt(fvg, asOf)}.` : "The displacement left no gap of the minimum size."),
      );
      if (disp && fvg && open) plan = makePlan(input, direction, zoneOf(fvg), direction === "bullish" ? disp.low : disp.high, "Beyond the displacement candle", cfg);
      conditions.push(rrCondition(plan, cfg));
      key = `displacement-fvg:${disp?.id ?? "none"}`;
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

export const obRetest: ModelDefinition = {
  id: "ob-retest",
  name: "Order-block retest",
  summary: "An order block proven by a break in the bias direction is retested; the entry is its mean threshold.",
  conditions: ["Higher-timeframe bias is bullish or bearish", "An order block in the bias direction, proven by a break (not spike-driven)", "The block is still active (not closed through)", "Reward-to-risk meets your minimum"],
  invalidation: "A close through the far side of the block (it becomes a breaker).",
  stopMethod: "Beyond the far side of the block plus the family's ATR buffer.",
  targetMethod: "Nearest untouched liquidity in the bias direction, then the higher-timeframe draw.",
  markets: ["deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const { condition: gate, direction } = biasGate(input);
    const conditions: Condition[] = [gate];
    let plan: TradePlan | null = null;
    let key = "ob-retest:none";
    if (direction) {
      const since = lookbackStart(input.entryBars, cfg.lookbackBars);
      const asOf = input.entry.asOf ?? 0;
      const blocks = known(input.entry).filter((d) => d.concept === "order-block" && d.direction === direction && d.confirmedAt >= since);
      const ob = blocks.at(-1) ?? null;
      conditions.push(ob ? cond("ob", "Order block proven by a break", "trigger", "pass", ob.explanation, [ob.id]) : cond("ob", "Order block proven by a break", "trigger", "pending", `No ${direction} order block in the last ${cfg.lookbackBars} bars.`));
      const st = ob ? stateAt(ob, asOf) : null;
      conditions.push(
        !ob
          ? cond("entry", "Block still active", "entry", "pending", "Needs a block first.")
          : st === "invalidated"
            ? cond("entry", "Block still active", "entry", "fail", "Price closed through the block; it is now a breaker.", [ob.id])
            : cond("entry", "Block still active", "entry", "pass", st === "mitigated" ? "Price has returned into the block and not closed through it." : "Block untouched so far; the entry waits at its mean threshold.", [ob.id]),
      );
      if (ob && st !== "invalidated") plan = makePlan(input, direction, zoneOf(ob), direction === "bullish" ? ob.low : ob.high, "Beyond the far side of the block", cfg);
      conditions.push(rrCondition(plan, cfg));
      key = `ob-retest:${ob?.id ?? "none"}`;
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

/** Which way an index's sudden moves go: Boom up, Crash down, Jump either way. */
export function spikeSideOf(symbol: string, family: string | null): "up" | "down" | "both" | null {
  if (family === "boom-crash") return /^BOOM/i.test(symbol) ? "up" : /^CRASH/i.test(symbol) ? "down" : null;
  if (family === "jump") return "both";
  return null;
}

export const postSpike: ModelDefinition = {
  id: "post-spike",
  name: "Post-spike structure",
  summary: "After a sudden move (spike or jump) has happened, wait for structure to shift and trade the entry it leaves. On Boom indices only sells, on Crash only buys: trading towards the next spike would mean predicting its timing, which this system never does.",
  conditions: ["A sudden move (spike or jump) has already happened", "Direction allowed for this index (Boom: sell only; Crash: buy only; Jump: the shift's direction)", "A structure shift after the spike that is not itself spike-driven", "An unfilled FVG or active order block formed after the spike", "Reward-to-risk meets your minimum, with the stop widened for sudden-move risk"],
  invalidation: "A new spike or a close beyond the post-spike extreme.",
  stopMethod: "Beyond the extreme reached since the spike plus a wide ATR buffer, because a single spike can jump any stop.",
  targetMethod: "Nearest untouched liquidity in the trade direction; R multiples only when no level exists.",
  markets: ["deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const side = input.synthetic ? spikeSideOf(input.synthetic.symbol, input.synthetic.family) : null;
    const conditions: Condition[] = [];
    if (!side) {
      conditions.push(cond("applicable", "Applies to Boom, Crash and Jump indices", "gate", "fail", "This index has no sudden-move pattern to react to."));
      return finish(this, input, conditions, null, null, "post-spike:na", this.invalidation);
    }
    const since = lookbackStart(input.entryBars, cfg.lookbackBars);
    // Spike-driven patterns are hidden from known(); read them directly, only as of the last bar.
    const asOf = input.entry.asOf ?? 0;
    const spikes = input.entry.detections.filter((d) => d.tags.spikeDriven && d.concept === "displacement" && d.confirmedAt <= asOf && d.confirmedAt >= since && (side === "both" || (side === "up" ? d.direction === "bullish" : d.direction === "bearish")));
    const spike = spikes.at(-1) ?? null;
    conditions.push(spike ? cond("spike", "A sudden move has happened", "trigger", "pass", `Sudden move at ${new Date(spike.confirmedAt * 1000).toISOString().slice(11, 16)} UTC (${spike.direction}).`, [spike.id]) : cond("spike", "A sudden move has happened", "trigger", "pending", "No spike or jump in the search window."));
    let direction: Direction | null = side === "up" ? "bearish" : side === "down" ? "bullish" : null;
    let plan: TradePlan | null = null;
    let key = "post-spike:none";
    if (spike) {
      const shifts = known(input.entry).filter((d) => (d.concept === "mss" || d.concept === "bos") && d.confirmedAt > spike.confirmedAt && (!direction || d.direction === direction));
      const shift = shifts[0] ?? null;
      if (!direction && shift) direction = shift.direction;
      conditions.push(
        cond("direction", "Direction allowed for this index", "gate", "pass", side === "up" ? "Boom index: sells only (no trading towards the next spike)." : side === "down" ? "Crash index: buys only (no trading towards the next spike)." : `Jump index: following the shift (${direction ?? "not yet known"}).`),
      );
      conditions.push(shift ? cond("shift", "Structure shift after the spike", "structure", "pass", shift.explanation, [shift.id]) : cond("shift", "Structure shift after the spike", "structure", "pending", `Waiting for a ${direction ?? ""} shift that is not spike-driven.`.replace("  ", " ")));
      const arr = shift && direction ? entryArrayAfter(input, direction, spike.confirmedAt) : null;
      conditions.push(arr ? cond("entry", "Entry array after the spike", "entry", "pass", arr.explanation, [arr.id]) : cond("entry", "Entry array after the spike", "entry", "pending", shift ? "No unfilled FVG or active block formed after the spike yet." : "Needs the shift first."));
      if (arr && direction) {
        const after = input.entryBars.filter((b) => b.time >= spike.formedAt);
        const extreme = direction === "bearish" ? Math.max(...after.map((b) => b.high)) : Math.min(...after.map((b) => b.low));
        plan = makePlan(input, direction, zoneOf(arr), extreme, "Beyond the extreme since the spike", cfg);
      }
      key = `post-spike:${spike.id}:${shift?.id ?? "none"}`;
    }
    conditions.push(rrCondition(plan, cfg));
    const notes = ["Spike timing is never predicted. A new spike can move price through the stop at any tick; the stop is widened for this, not guaranteed."];
    return finish(this, input, conditions, direction, plan, key, this.invalidation, notes);
  },
};

/** Fixed one-hour window, 15:00–16:00 UTC. Synthetics have no sessions; the hour is arbitrary. */
const SB_UTC_START = 15 * 3600;

export const silverBulletUtc: ModelDefinition = {
  id: "silver-bullet-utc",
  name: "Silver Bullet (UTC window)",
  summary: "The Silver Bullet sequence (sweep, displacement shift, FVG) inside a fixed 15:00–16:00 UTC hour. Synthetic indices have no sessions, so the hour has no special meaning: this is evaluated only, to see whether the pattern behaves any differently.",
  conditions: ["Inside (or just after) the 15:00–16:00 UTC window", "Higher-timeframe bias defined", "Liquidity swept from up to 60 minutes before the window", "Displacement shift inside the window", "FVG formed inside the window, still unfilled", "Reward-to-risk meets your minimum"],
  invalidation: "The window closes without an FVG, or price closes beyond the sweep extreme.",
  stopMethod: "Beyond the sweep extreme plus the family's ATR buffer.",
  targetMethod: "Nearest opposing liquidity, then the draw on liquidity.",
  markets: ["deriv"],
  entryTimeframe: "5M",
  confirmationTimeframe: "5M",
  evaluate(input) {
    const cfg = cfgOf(input);
    const asOf = input.entry.asOf ?? 0;
    const day = Math.floor(asOf / 86400) * 86400;
    let start = day + SB_UTC_START;
    if (asOf < start) start -= 86400;
    const end = start + 3600;
    const inside = asOf >= start && asOf < end;
    const recentlyClosed = !inside && asOf - end < 2 * 3600;
    const conditions: Condition[] = [
      inside || recentlyClosed
        ? cond("window", "15:00–16:00 UTC window", "gate", "pass", inside ? "Inside the window." : "The window has closed; checking what formed inside it.")
        : cond("window", "15:00–16:00 UTC window", "gate", "pending", "Outside the window. Next starts at 15:00 UTC."),
    ];
    const { condition: gate, direction } = biasGate(input);
    conditions.push(gate);
    let plan: TradePlan | null = null;
    let key = `silver-bullet-utc:${start}`;
    if (direction && (inside || recentlyClosed)) {
      const seq = sweepMssEntry(input, direction, cfg, { since: start - 3600, until: end, entryKinds: ["fvg"], mssMustBeInRange: true });
      if (seq.entryArray && !(seq.entryArray.confirmedAt >= start && seq.entryArray.confirmedAt < end)) {
        const e = seq.conditions.find((c) => c.id === "entry")!;
        e.result = "pending";
        e.detail = "The available FVG formed outside the window.";
        seq.entryArray = null;
      }
      if (!inside) for (const c of seq.conditions) if (c.result === "pending") ((c.result = "fail"), (c.detail = `${c.detail} The window has closed.`));
      conditions.push(...seq.conditions);
      if (seq.entryArray && seq.sweep) plan = makePlan(input, direction, zoneOf(seq.entryArray), direction === "bullish" ? seq.sweep.low : seq.sweep.high, "Beyond the sweep extreme", cfg);
      conditions.push(rrCondition(plan, cfg));
      key = `silver-bullet-utc:${start}:${seq.sweep?.id ?? "none"}`;
    }
    return finish(this, input, conditions, direction, plan, key, this.invalidation);
  },
};

// ---------------------------------------------------------------------------

/**
 * Boom/Crash direction rule (approved 30 Nov 2026): on Boom indices only
 * sells, on Crash indices only buys, for every strategy. A setup in the
 * spike direction would amount to waiting for the next spike, i.e.
 * predicting its timing, so it becomes No trade with this reason.
 */
export function withDriftRule(model: ModelDefinition): ModelDefinition {
  return {
    ...model,
    evaluate(input) {
      const r = model.evaluate.call(model, input);
      const side = input.synthetic ? spikeSideOf(input.synthetic.symbol, input.synthetic.family) : null;
      if ((side !== "up" && side !== "down") || r.direction === null) return r;
      const allowed = side === "up" ? "bearish" : "bullish";
      const label = "Direction allowed for this index";
      const why = side === "up" ? "Boom index: sells only. A buy would be trading towards the next spike, which means predicting its timing." : "Crash index: buys only. A sell would be trading towards the next spike, which means predicting its timing.";
      if (r.direction === allowed) {
        if (r.conditions.some((c) => c.id === "direction")) return r;
        const conditions = [cond("drift", label, "gate", "pass", why), ...r.conditions];
        return { ...r, conditions, ...summarise(conditions) };
      }
      const conditions = [cond("drift", label, "gate", "fail", why), ...r.conditions];
      return { ...r, conditions, ...summarise(conditions), status: "No trade", direction: null, plan: null, lifecycle: { state: "pending" }, confirmedAt: null };
    },
  };
}

export type StrategyRole = "recommend" | "evaluate-only";

export interface SyntheticStrategy {
  model: ModelDefinition;
  role: StrategyRole;
  /** Families it runs on; "all" for every discovered family. */
  families: string[] | "all";
  /** Why it does not run on other families. */
  excludedReason?: string;
}

const STEADY = ["volatility", "volatility-1s", "step", "range-break", "daily-trend", "forex-basket", "commodity-basket"];

/** The nine synthetic strategies, in display order. */
export const SYNTHETIC_STRATEGIES: SyntheticStrategy[] = [
  { model: withDriftRule(structureContinuation), role: "recommend", families: "all" },
  { model: withDriftRule(sweepMss), role: "recommend", families: "all" },
  { model: withDriftRule(displacementFvg), role: "recommend", families: [...STEADY, "jump"], excludedReason: "On Boom/Crash nearly every displacement is a spike, which is random." },
  { model: withDriftRule(obRetest), role: "recommend", families: "all" },
  { model: withDriftRule(ote), role: "recommend", families: "all" },
  { model: withDriftRule(unicorn), role: "recommend", families: STEADY, excludedReason: "Breakers on spike and jump indices are mostly created by random sudden moves." },
  { model: withDriftRule(postSpike), role: "recommend", families: ["boom-crash", "jump"], excludedReason: "Only Boom, Crash and Jump indices have sudden moves to react to." },
  { model: withDriftRule(ict2022), role: "evaluate-only", families: "all" },
  { model: withDriftRule(silverBulletUtc), role: "evaluate-only", families: "all" },
];

export const SYNTHETIC_MODEL_IDS: ModelId[] = SYNTHETIC_STRATEGIES.map((s) => s.model.id);

export function strategiesFor(family: string | null): { applicable: SyntheticStrategy[]; excluded: Array<{ strategy: SyntheticStrategy; reason: string }> } {
  const applicable: SyntheticStrategy[] = [];
  const excluded: Array<{ strategy: SyntheticStrategy; reason: string }> = [];
  for (const s of SYNTHETIC_STRATEGIES) {
    if (s.families === "all" || (family && s.families.includes(family))) applicable.push(s);
    else excluded.push({ strategy: s, reason: s.excludedReason ?? "Not used on this family." });
  }
  return { applicable, excluded };
}

/**
 * Per-family strategy settings. Stops on spike and jump indices get a wide
 * buffer because one sudden move can pass any stop (contract-level buffers
 * follow in Stage F).
 */
export function syntheticModelConfig(family: string | null): Partial<ModelConfig> {
  switch (family) {
    case "boom-crash":
      return { stopBufferAtr: 1.5, minRR: 2 };
    case "jump":
      return { stopBufferAtr: 1, minRR: 2 };
    case "step":
      return { stopBufferAtr: 0.3, minRR: 2 };
    default:
      return { stopBufferAtr: 0.2, minRR: 2 };
  }
}

/** Plain explanation of a family's stop setting, shown with the strategy. */
export function stopBufferNote(family: string | null): string {
  const b = syntheticModelConfig(family).stopBufferAtr ?? DEFAULT_MODEL_CONFIG.stopBufferAtr;
  return `Stops include a ${b} × ATR buffer for this family${family === "boom-crash" || family === "jump" ? " because a single spike or jump can pass any stop" : ""}.`;
}
