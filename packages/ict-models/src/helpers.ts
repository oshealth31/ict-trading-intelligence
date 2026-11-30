import type { ForexSetupStatus, MarketKind } from "@ict/core";
import { atrSeries, stateAt, type Analysis, type Bar, type Detection, type Direction } from "@ict/ict-engine";
import type { Condition, ConditionRole, Lifecycle, ModelConfig, ModelInput, Target, TradePlan } from "./types";

/** Detections known at the analysis' last bar (defensive: never use later ones). */
export function known(a: Analysis | null): Detection[] {
  if (!a || a.asOf === null) return [];
  // Patterns created by a random spike/jump on a synthetic index are shown
  // on the chart but never used as setup evidence.
  return a.detections.filter((d) => d.confirmedAt <= a.asOf! && !d.tags.spikeDriven);
}

export function lastAtr(bars: Bar[]): number | undefined {
  return atrSeries(bars, 14).at(-1);
}

/** Open time of the bar `n` bars before the last one. */
export function lookbackStart(bars: Bar[], n: number): number {
  return bars[Math.max(0, bars.length - 1 - n)]?.time ?? 0;
}

export const opposite = (d: Direction): Direction => (d === "bullish" ? "bearish" : "bullish");

export function cond(id: string, label: string, role: ConditionRole, result: Condition["result"], detail: string, evidence: string[] = [], required = true): Condition {
  return { id, label, role, required, result, detail, evidence };
}

/** Higher-timeframe bias gate shared by most models. */
export function biasGate(input: ModelInput): { condition: Condition; direction: Direction | null } {
  const b = input.mtf?.htfBias ?? null;
  if (!input.mtf) return { condition: cond("htf-bias", "Higher-timeframe bias", "gate", "pending", "Multi-timeframe data not loaded."), direction: null };
  if (b === "neutral" || !b) return { condition: cond("htf-bias", "Higher-timeframe bias", "gate", "fail", `Monthly/Weekly/Daily do not agree (score ${input.mtf.alignmentScore}%).`), direction: null };
  return { condition: cond("htf-bias", "Higher-timeframe bias", "gate", "pass", `${b} with ${input.mtf.alignmentScore}% weighted agreement.`), direction: b };
}

export interface SequenceResult {
  conditions: Condition[];
  sweep: Detection | null;
  mss: Detection | null;
  entryArray: Detection | null;
}

/**
 * The core ICT sequence used by several models, searched only after `since`
 * (and before `until`, when given):
 *   1. a liquidity sweep against the trade (sell-side for longs),
 *   2. a displacement MSS in the trade direction after that sweep,
 *   3. an FVG (or order block) in the trade direction formed by that move,
 *      still unfilled at the last bar.
 */
export function sweepMssEntry(
  input: ModelInput,
  direction: Direction,
  cfg: ModelConfig,
  opts: { since: number; until?: number; sweepLevels?: string[]; sweepLabel?: string; entryKinds?: Array<"fvg" | "order-block" | "breaker">; mssMustBeInRange?: boolean } = { since: 0 },
): SequenceResult {
  const dets = known(input.entry);
  const asOf = input.entry.asOf ?? 0;
  const until = opts.until ?? Infinity;
  const inRange = (t: number) => t >= opts.since && t <= until;
  const sideWord = direction === "bullish" ? "sell-side" : "buy-side";
  const SideWord = sideWord[0]!.toUpperCase() + sideWord.slice(1);

  const sweeps = dets.filter((d) => d.concept === "liquidity-sweep" && d.direction === direction && inRange(d.confirmedAt) && (!opts.sweepLevels || opts.sweepLevels.includes(String(d.tags.levelConcept))));
  const sweep = sweeps.at(-1) ?? null;
  const conditions: Condition[] = [];
  conditions.push(
    sweep
      ? cond("sweep", opts.sweepLabel ?? `${SideWord} liquidity swept`, "trigger", "pass", `Swept ${sweep.tags.levelConcept} at ${sweep.evidence.measured?.level}, closed back inside.`, [sweep.id])
      : cond("sweep", opts.sweepLabel ?? `${SideWord} liquidity swept`, "trigger", "pending", `No ${sideWord} sweep${opts.sweepLevels ? ` of ${opts.sweepLevels.join("/")}` : ""} in the search window yet.`),
  );

  let mss: Detection | null = null;
  if (sweep) {
    const candidates = dets.filter((d) => d.concept === "mss" && d.direction === direction && d.confirmedAt >= sweep.confirmedAt && (!opts.mssMustBeInRange || inRange(d.confirmedAt)));
    mss = candidates.find((d) => !cfg.requireDisplacement || d.tags.withDisplacement === true) ?? null;
    const noDisp = !mss && candidates.length > 0;
    conditions.push(
      mss
        ? cond("mss", "Displacement + market structure shift", "structure", "pass", mss.explanation, [mss.id])
        : cond("mss", "Displacement + market structure shift", "structure", "pending", noDisp ? "Structure shifted but without displacement; waiting for a displacement MSS." : `Waiting for a ${direction} close through the protected swing.`),
    );
  } else {
    conditions.push(cond("mss", "Displacement + market structure shift", "structure", "pending", "Needs the sweep first."));
  }

  let entryArray: Detection | null = null;
  const kinds = opts.entryKinds ?? ["fvg", "order-block"];
  if (sweep && mss) {
    const arrays = dets.filter(
      (d) =>
        kinds.includes(d.concept as "fvg") &&
        d.direction === direction &&
        d.formedAt >= sweep.formedAt &&
        d.confirmedAt <= mss.confirmedAt + 3 * 86400 &&
        !["filled", "inverted", "invalidated"].includes(stateAt(d, asOf) ?? ""),
    );
    // Prefer an FVG (ICT's primary entry), then an order block.
    entryArray = arrays.find((d) => d.concept === "fvg") ?? arrays.at(-1) ?? null;
    conditions.push(
      entryArray
        ? cond("entry", `Entry array (${kinds.join(" / ").toUpperCase()})`, "entry", "pass", entryArray.explanation, [entryArray.id])
        : cond("entry", `Entry array (${kinds.join(" / ").toUpperCase()})`, "entry", "pending", "No unfilled entry array left by the displacement yet."),
    );
  } else {
    conditions.push(cond("entry", `Entry array (${kinds.join(" / ").toUpperCase()})`, "entry", "pending", "Needs the MSS first."));
  }
  return { conditions, sweep, mss, entryArray };
}

/**
 * Targets in the trade direction beyond the entry: untouched liquidity on
 * the context and entry timeframes, then the higher-timeframe draw on
 * liquidity. Missing targets are filled with R multiples, labelled so.
 */
export function buildTargets(input: ModelInput, direction: Direction, entry: number, stop: number): Target[] {
  const out: Target[] = [];
  const pools = [...known(input.context), ...known(input.entry)].filter(
    (d) => ["swing-high", "swing-low", "equal-highs", "equal-lows", "pdh", "pdl", "pwh", "pwl", "asia-high", "asia-low"].includes(d.concept) && d.tags.side === (direction === "bullish" ? "buy-side" : "sell-side"),
  );
  const asOfs = [input.context?.asOf ?? 0, input.entry.asOf ?? 0];
  const prices = new Set<number>();
  const candidates = pools
    .filter((d) => {
      const at = d.timeframe === input.entry.timeframe ? asOfs[1]! : asOfs[0]!;
      return stateAt(d, at) === "untouched";
    })
    .map((d) => ({ price: direction === "bullish" ? d.high : d.low, label: `${d.concept} (${d.timeframe})` }))
    .filter((t) => (direction === "bullish" ? t.price > entry : t.price < entry))
    .sort((a, b) => (direction === "bullish" ? a.price - b.price : b.price - a.price));
  for (const c of candidates) {
    if (out.length >= 2) break;
    const key = Math.round(c.price * 1e6);
    if (prices.has(key)) continue;
    prices.add(key);
    out.push({ price: c.price, label: c.label, source: "liquidity" });
  }
  const draw = input.mtf?.drawOnLiquidity.target;
  if (draw && out.length < 3) {
    const price = direction === "bullish" ? draw.high : draw.low;
    if ((direction === "bullish" ? price > (out.at(-1)?.price ?? entry) : price < (out.at(-1)?.price ?? entry))) out.push({ price, label: `HTF draw: ${draw.concept} (${input.mtf!.drawOnLiquidity.timeframe})`, source: "liquidity" });
  }
  const risk = Math.abs(entry - stop);
  let r = 2;
  while (out.length < 3 && risk > 0) {
    const price = direction === "bullish" ? entry + r * risk : entry - r * risk;
    if (!out.some((t) => (direction === "bullish" ? t.price >= price : t.price <= price))) out.push({ price, label: `${r}R (no liquidity target)`, source: "r-multiple" });
    r++;
  }
  return out.sort((a, b) => (direction === "bullish" ? a.price - b.price : b.price - a.price)).slice(0, 3);
}

export function makePlan(input: ModelInput, direction: Direction, zone: { low: number; high: number; refined: number; source: string }, stopExtreme: number, stopLabel: string, cfg: ModelConfig): TradePlan {
  const atr = lastAtr(input.entryBars) ?? 0;
  const buffer = cfg.stopBufferAtr * atr;
  const stop = direction === "bullish" ? stopExtreme - buffer : stopExtreme + buffer;
  const targets = buildTargets(input, direction, zone.refined, stop);
  const risk = Math.abs(zone.refined - stop);
  const tp1 = targets[0];
  const rr = tp1 && risk > 0 ? Math.round((Math.abs(tp1.price - zone.refined) / risk) * 100) / 100 : null;
  return { direction, entry: zone, stop, stopReason: `${stopLabel}${buffer ? ` + ${cfg.stopBufferAtr} × ATR buffer` : ""}`, targets, rr };
}

export function rrCondition(plan: TradePlan | null, cfg: ModelConfig): Condition {
  if (!plan) return cond("rr", `Risk-to-reward ≥ ${cfg.minRR}`, "risk", "pending", "Needs a full plan (entry, stop, target).");
  if (plan.rr === null) return cond("rr", `Risk-to-reward ≥ ${cfg.minRR}`, "risk", "fail", "No valid target beyond the entry.");
  const tp = plan.targets[0]!;
  return plan.rr >= cfg.minRR
    ? cond("rr", `Risk-to-reward ≥ ${cfg.minRR}`, "risk", "pass", `1 : ${plan.rr} to ${tp.label}.`)
    : cond("rr", `Risk-to-reward ≥ ${cfg.minRR}`, "risk", "fail", `Only 1 : ${plan.rr} to ${tp.label}. Below your minimum, so no trade.`);
}

/**
 * What happened after confirmation, bar by bar (entry timeframe):
 * stop level breached before the entry zone is reached → invalidated;
 * entry zone reached → active; then TP1 → target, stop → stopped.
 * If stop and target fall in the same bar, the stop is assumed first.
 */
export function lifecycle(plan: TradePlan | null, confirmedAt: number | null, bars: Bar[]): Lifecycle {
  if (!plan || confirmedAt === null) return { state: "pending" };
  const bull = plan.direction === "bullish";
  const tp1 = plan.targets[0]?.price;
  let enteredAt: number | null = null;
  for (const b of bars) {
    if (b.time <= confirmedAt) continue;
    if (enteredAt === null) {
      const hitStop = bull ? b.low <= plan.stop : b.high >= plan.stop;
      const touched = bull ? b.low <= plan.entry.high : b.high >= plan.entry.low;
      if (hitStop && !touched) return { state: "invalidated", at: b.time, reason: "Price went beyond the stop level before reaching the entry zone." };
      if (touched) {
        enteredAt = b.time;
        if (hitStop) return { state: "stopped", at: b.time, enteredAt };
        if (tp1 !== undefined && (bull ? b.high >= tp1 : b.low <= tp1)) return { state: "target", at: b.time, enteredAt };
        continue;
      }
      if (tp1 !== undefined && (bull ? b.high >= tp1 : b.low <= tp1)) return { state: "invalidated", at: b.time, reason: "Target reached without a return to the entry zone (missed move)." };
    } else {
      if (bull ? b.low <= plan.stop : b.high >= plan.stop) return { state: "stopped", at: b.time, enteredAt };
      if (tp1 !== undefined && (bull ? b.high >= tp1 : b.low <= tp1)) return { state: "target", at: b.time, enteredAt };
    }
  }
  return enteredAt === null ? { state: "pending" } : { state: "active", at: enteredAt };
}

/**
 * Status from the checklist. A failed required condition means NO TRADE.
 * "Confirmed setup" only when every required condition passes.
 */
export function deriveStatus(conditions: Condition[], life: Lifecycle): ForexSetupStatus {
  const req = conditions.filter((c) => c.required);
  if (req.some((c) => c.result === "fail")) return "No trade";
  if (req.every((c) => c.result === "pass")) {
    switch (life.state) {
      case "active":
        return "Active trade";
      case "target":
        return "Target reached";
      case "stopped":
        return "Stop loss reached";
      case "invalidated":
        return "Setup invalidated";
      default:
        return "Confirmed setup";
    }
  }
  const passed = (role: ConditionRole) => req.some((c) => c.role === role && c.result === "pass");
  if (passed("structure") || passed("entry")) return "Awaiting confirmation";
  if (passed("trigger")) return "Potential setup";
  return "Waiting for setup";
}

/** Latest time among passing required conditions' evidence = when the setup was confirmed. */
export function confirmedTime(conditions: Condition[], detections: Detection[], status: ForexSetupStatus): number | null {
  if (status === "No trade" || status === "Waiting for setup" || status === "Potential setup" || status === "Awaiting confirmation") return null;
  const ids = new Set(conditions.filter((c) => c.required).flatMap((c) => c.evidence));
  const times = detections.filter((d) => ids.has(d.id)).map((d) => d.confirmedAt);
  return times.length ? Math.max(...times) : null;
}

export function summarise(conditions: Condition[]): { reasonsFor: string[]; reasonsAgainst: string[] } {
  return {
    reasonsFor: conditions.filter((c) => c.result === "pass").map((c) => `${c.label}: ${c.detail}`),
    reasonsAgainst: conditions.filter((c) => c.result !== "pass" && (c.required || c.result === "fail")).map((c) => `${c.label}: ${c.detail}`),
  };
}

export function notApplicable(market: MarketKind, reason: string): Condition {
  return cond("applicable", `Applies to ${market === "deriv" ? "synthetic indices" : "this market"}`, "gate", "fail", reason);
}
