import type { MarketKind } from "@ict/core";
import { stateAt, type Analysis, type MultiTimeframe } from "@ict/ict-engine";
import type { ModelResult } from "@ict/ict-models";

/**
 * The fact sheet is the ONLY market information the AI receives. Every
 * price in it is also added to `allowedPrices`; the guardrails reject any
 * price in the AI's answer that is not on this list.
 */
export interface Fact {
  id: string;
  text: string;
}

export interface FactSheet {
  symbol: string;
  instrument: string;
  market: MarketKind;
  decimals: number;
  asOf: number | null;
  lastClose: number | null;
  facts: Fact[];
  allowedPrices: number[];
  /** Other numbers the AI may quote (R:R values, scores). */
  allowedNumbers: number[];
  setups: ModelResult[];
  hasConfirmedSetup: boolean;
}

export interface FactInput {
  symbol: string;
  instrument: string;
  market: MarketKind;
  decimals: number;
  mtf: MultiTimeframe | null;
  /** Analyses by timeframe (e.g. D, 4H, 1H, 15M, 5M). */
  analyses: Analysis[];
  lastClose: number | null;
  setups: ModelResult[];
}

const CONFIRMED = new Set(["Confirmed setup", "Active trade"]);

export function buildFacts(input: FactInput): FactSheet {
  const facts: Fact[] = [];
  const prices = new Set<number>();
  const numbers = new Set<number>();
  const fp = (v: number) => {
    prices.add(v);
    return v.toFixed(input.decimals);
  };
  const add = (id: string, text: string) => facts.push({ id, text });

  add("instrument", `${input.instrument} (${input.symbol}), market: ${input.market === "forex" ? "Forex" : "Deriv synthetic index"}. Prices from Deriv; display decimals ${input.decimals}.`);
  if (input.market === "deriv") add("synthetic-caveat", "Synthetic index: liquidity is chart-based price levels only, not verified resting orders. No Forex sessions or kill zones apply. No institutional manipulation may be claimed.");
  if (input.lastClose !== null) add("last-close", `Last closed bar close: ${fp(input.lastClose)}.`);

  if (input.mtf) {
    const m = input.mtf;
    add("mtf-bias", `Higher-timeframe bias: ${m.htfBias} (weighted agreement ${m.alignmentScore}%). Intraday bias: ${m.intradayBias}. Aligned: ${m.aligned ? "yes" : "no"}.`);
    numbers.add(m.alignmentScore);
    for (const v of m.views) add(`tf-${v.timeframe}`, `${v.timeframe}: bias ${v.bias}${v.zone ? `, price in ${v.zone}` : ""}. ${v.reason}`);
    if (m.drawOnLiquidity.target) {
      const t = m.drawOnLiquidity.target;
      add("draw", `Draw on liquidity: ${fp(m.htfBias === "bullish" ? t.high : t.low)} (${t.concept}, ${m.drawOnLiquidity.timeframe}).`);
    } else add("draw", `Draw on liquidity: none. ${m.drawOnLiquidity.reason}`);
  }

  for (const a of input.analyses) {
    const tf = a.timeframe;
    const r = a.dealingRange;
    if (r) {
      add(`range-${tf}`, `${tf} dealing range ${fp(r.low)}–${fp(r.high)}, equilibrium ${fp(r.equilibrium)}; price ${r.outside ? `${r.outside} the range` : `in ${r.zone}`}. OTE (${r.ote.for}) ${fp(r.ote.low)}–${fp(r.ote.high)}.`);
    }
    if (a.lastStructure) add(`structure-${tf}`, `${tf} last structure: ${a.lastStructure.concept.toUpperCase()} ${a.lastStructure.direction} at ${fp(a.lastStructure.low)}.`);
    if (a.liquidityTargets.above) add(`bsl-${tf}`, `${tf} nearest buy-side liquidity: ${fp(a.liquidityTargets.above.high)} (${a.liquidityTargets.above.concept}).`);
    if (a.liquidityTargets.below) add(`ssl-${tf}`, `${tf} nearest sell-side liquidity: ${fp(a.liquidityTargets.below.low)} (${a.liquidityTargets.below.concept}).`);
    const asOf = a.asOf ?? 0;
    const sweeps = a.detections.filter((d) => d.concept === "liquidity-sweep").slice(-2);
    for (const s of sweeps) add(`sweep-${tf}-${s.confirmedAt}`, `${tf} ${s.tags.side} sweep at ${fp(Number(s.evidence.measured?.level ?? s.low))} (${s.tags.levelConcept}). A sweep alone is not a reversal.`);
    const fvgs = a.detections.filter((d) => d.concept === "fvg" && !["filled", "inverted"].includes(stateAt(d, asOf) ?? "")).slice(-3);
    for (const f of fvgs) add(`fvg-${tf}-${f.confirmedAt}`, `${tf} unfilled ${f.direction} FVG ${fp(f.low)}–${fp(f.high)}, CE ${fp(Number(f.tags.ce))}, state ${stateAt(f, asOf)}.`);
  }

  for (const s of input.setups) {
    const parts = [`${s.modelName}: status ${s.status}${s.direction && s.status !== "No trade" ? `, direction ${s.direction}` : ""}.`];
    const missing = s.conditions.filter((c) => c.required && c.result !== "pass").map((c) => `${c.label} (${c.result}: ${c.detail})`);
    if (missing.length) parts.push(`Not met: ${missing.join("; ")}.`);
    if (s.plan) {
      parts.push(`Plan: entry ${fp(s.plan.entry.low)}–${fp(s.plan.entry.high)} (refined ${fp(s.plan.entry.refined)}), stop ${fp(s.plan.stop)}, targets ${s.plan.targets.map((t) => `${fp(t.price)} (${t.label})`).join(", ")}, R:R ${s.plan.rr ?? "n/a"}.`);
      if (s.plan.rr !== null) numbers.add(s.plan.rr);
    }
    const gate = (s as { recommendation?: { allowed: boolean; reason: string } }).recommendation;
    if (gate) parts.push(gate.allowed ? `Recommendation allowed: ${gate.reason}` : `No recommendation: ${gate.reason}`);
    else parts.push(s.statisticallyValidated ? "Validated by its own backtest on this instrument (past data only)." : "Not statistically validated.");
    add(`model-${s.modelId}`, parts.join(" "));
  }

  return {
    symbol: input.symbol,
    instrument: input.instrument,
    market: input.market,
    decimals: input.decimals,
    asOf: input.mtf ? Math.max(...input.analyses.map((a) => a.asOf ?? 0)) : null,
    lastClose: input.lastClose,
    facts,
    allowedPrices: [...prices],
    allowedNumbers: [...numbers],
    setups: input.setups,
    hasConfirmedSetup: input.setups.some((s) => CONFIRMED.has(s.status)),
  };
}

export function factsAsText(sheet: FactSheet): string {
  return sheet.facts.map((f) => `[${f.id}] ${f.text}`).join("\n");
}
