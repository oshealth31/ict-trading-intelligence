import type { MarketKind, ForexSetupStatus } from "@ict/core";
import type { Analysis, Bar, Direction, MultiTimeframe } from "@ict/ict-engine";

export type ModelId =
  | "silver-bullet"
  | "ict-2022"
  | "judas-swing"
  | "unicorn"
  | "ote"
  | "power-of-three"
  | "sweep-mss"
  // Synthetic-only strategies (Deriv Stage E)
  | "structure-continuation"
  | "displacement-fvg"
  | "ob-retest"
  | "post-spike"
  | "silver-bullet-utc";

export type ConditionResult = "pass" | "fail" | "pending";

/**
 * Role decides how a condition moves the status:
 * gate      – must hold before anything else counts (bias, window)
 * trigger   – the first event (usually a liquidity sweep) → "Potential setup"
 * structure – confirmation (displacement + MSS) → "Awaiting confirmation"
 * entry     – a defined entry array → with all others passing, "Confirmed setup"
 * risk      – plan quality (R:R); a fail means NO TRADE
 * context   – informative; never blocks
 */
export type ConditionRole = "gate" | "trigger" | "structure" | "entry" | "risk" | "context";

export interface Condition {
  id: string;
  label: string;
  role: ConditionRole;
  required: boolean;
  result: ConditionResult;
  detail: string;
  /** Detection ids that support the result. */
  evidence: string[];
}

export interface Target {
  price: number;
  label: string;
  /** Where the target came from: a liquidity pool, a range extreme, or an R multiple. */
  source: "liquidity" | "range" | "r-multiple" | "extension";
}

export interface TradePlan {
  direction: Direction;
  entry: { low: number; high: number; refined: number; source: string };
  stop: number;
  stopReason: string;
  targets: Target[];
  /** Reward ÷ risk to TP1 from the refined entry. */
  rr: number | null;
}

export type Lifecycle =
  | { state: "pending" }
  | { state: "active"; at: number }
  | { state: "target"; at: number; enteredAt: number }
  | { state: "stopped"; at: number; enteredAt: number }
  | { state: "invalidated"; at: number; reason: string };

export interface ModelResult {
  modelId: ModelId;
  modelName: string;
  market: MarketKind;
  status: ForexSetupStatus;
  direction: Direction | null;
  conditions: Condition[];
  plan: TradePlan | null;
  lifecycle: Lifecycle;
  reasonsFor: string[];
  reasonsAgainst: string[];
  invalidation: string;
  entryTimeframe: string;
  confirmationTimeframe: string;
  /** Time the last required condition was met (null if not confirmed). */
  confirmedAt: number | null;
  asOf: number | null;
  /** Stable while the same setup is evolving (e.g. model + sweep id). */
  setupKey: string;
  /** Never true in this stage: no model has passed historical validation yet. */
  /** True only when the latest backtest on this instrument validated the model (set by the API). */
  statisticallyValidated: boolean;
  notes: string[];
}

export interface ModelConfig {
  enabled: boolean;
  /** Minimum reward-to-risk to TP1. Below it: NO TRADE. */
  minRR: number;
  /** Entry-timeframe bars to look back for the trigger. */
  lookbackBars: number;
  /** MSS must include displacement. */
  requireDisplacement: boolean;
  /** Stop beyond the sweep/leg extreme by this many ATR. */
  stopBufferAtr: number;
}

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  enabled: true,
  minRR: 2,
  lookbackBars: 48,
  requireDisplacement: true,
  stopBufferAtr: 0.1,
};

export interface ModelInput {
  market: MarketKind;
  /** Entry timeframe analysis (e.g. 5M): sweeps, MSS, FVGs, blocks. */
  entry: Analysis;
  /** Completed bars of the entry timeframe (for lifecycle and ATR). */
  entryBars: Bar[];
  /** Context timeframe analysis (e.g. 1H): liquidity targets, dealing range. */
  context: Analysis | null;
  mtf: MultiTimeframe | null;
  config?: Partial<ModelConfig>;
  /** Synthetic index being evaluated (Deriv Stage E): family and symbol. */
  synthetic?: { symbol: string; family: string | null };
}

export interface ModelDefinition {
  id: ModelId;
  name: string;
  summary: string;
  /** Plain-language conditions, in order, as shown in the Strategy Library. */
  conditions: string[];
  invalidation: string;
  stopMethod: string;
  targetMethod: string;
  markets: MarketKind[];
  entryTimeframe: string;
  confirmationTimeframe: string;
  evaluate: (input: ModelInput) => ModelResult;
}
