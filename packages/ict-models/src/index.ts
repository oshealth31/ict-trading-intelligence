import type { DerivSetupStatus, ForexSetupStatus } from "@ict/core";
import { MODELS } from "./models";
import type { ModelConfig, ModelId, ModelInput, ModelResult } from "./types";

export * from "./types";
export * from "./helpers";
export * from "./windows";
export { MODELS, sweepMss, silverBullet, ict2022, judasSwing, unicorn, ote, powerOfThree } from "./models";
export * from "./synthetic";
import { SYNTHETIC_STRATEGIES } from "./synthetic";

/** Every model, Forex and synthetic, without duplicates (for backtests and the library). */
export const ALL_MODELS = [...MODELS, ...SYNTHETIC_STRATEGIES.map((s) => s.model).filter((m) => !MODELS.some((x) => x.id === m.id))];

/** Models a market runs: Forex the seven, synthetics their own (wrapped) versions. */
export function modelsFor(market: "forex" | "deriv") {
  return market === "deriv" ? SYNTHETIC_STRATEGIES.map((s) => s.model) : MODELS;
}

/** Runs every enabled model. Per-model config overrides the shared config. */
export function evaluateAll(input: ModelInput, perModel: Partial<Record<ModelId, Partial<ModelConfig>>> = {}): ModelResult[] {
  return MODELS.filter((m) => perModel[m.id]?.enabled !== false).map((m) => m.evaluate({ ...input, config: { ...input.config, ...perModel[m.id] } }));
}

/** Deriv uses three statuses: anything short of confirmed is "Monitoring". */
export function toDerivStatus(s: ForexSetupStatus): DerivSetupStatus {
  if (s === "No trade" || s === "Setup invalidated" || s === "Stop loss reached" || s === "Target reached") return "No trade";
  if (s === "Confirmed setup" || s === "Active trade") return "Confirmed setup";
  return "Monitoring";
}

export const NO_TRADE_MESSAGE = "NO TRADE — The required ICT conditions have not been confirmed.";
