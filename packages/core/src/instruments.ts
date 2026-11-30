import type { MarketKind } from "./market";

/**
 * Forex instrument specifications. Pip size is per instrument, never a
 * global assumption (JPY pairs use 0.01, most others 0.0001).
 */
export interface ForexInstrument {
  market: "forex";
  symbol: string; // e.g. "EUR/USD"
  base: string;
  quote: string;
  group: "major" | "cross";
  /** Pip is 10^pipLocation, e.g. -4 means 0.0001. */
  pipLocation: number;
  /** Decimal places quoted by most providers (one beyond the pip). */
  displayDecimals: number;
  /** Units per standard lot. */
  contractSize: number;
}

function fx(symbol: string, group: ForexInstrument["group"]): ForexInstrument {
  const [base, quote] = symbol.split("/") as [string, string];
  const jpy = quote === "JPY";
  return {
    market: "forex",
    symbol,
    base,
    quote,
    group,
    pipLocation: jpy ? -2 : -4,
    displayDecimals: jpy ? 3 : 5,
    contractSize: 100_000,
  };
}

export const FOREX_INSTRUMENTS: readonly ForexInstrument[] = [
  fx("EUR/USD", "major"),
  fx("GBP/USD", "major"),
  fx("USD/JPY", "major"),
  fx("USD/CHF", "major"),
  fx("AUD/USD", "major"),
  fx("NZD/USD", "major"),
  fx("USD/CAD", "major"),
  fx("EUR/GBP", "cross"),
  fx("EUR/JPY", "cross"),
  fx("GBP/JPY", "cross"),
  fx("AUD/JPY", "cross"),
  fx("EUR/AUD", "cross"),
  fx("GBP/AUD", "cross"),
];

export function pipSize(inst: Pick<ForexInstrument, "pipLocation">): number {
  return 10 ** inst.pipLocation;
}

/** Price distance expressed in pips, rounded to 0.1 pip. */
export function priceDistanceInPips(distance: number, inst: Pick<ForexInstrument, "pipLocation">): number {
  return Math.round((Math.abs(distance) / pipSize(inst)) * 10) / 10;
}

/**
 * Deriv synthetic families. The concrete instrument list is discovered
 * from the Deriv API at runtime (Stage A); nothing here assumes a given
 * instrument exists on a given account. Contract specs are retrieved or
 * configured per instrument, never derived from Forex pips.
 */
export type DerivFamily =
  | "volatility"
  | "volatility-1s"
  | "boom-crash"
  | "step"
  | "jump"
  | "range-break"
  | "dex"
  | "drift-switch"
  | "multi-step"
  | "skew-step"
  | "trek"
  | "hybrid"
  | "daily-trend"
  | "forex-basket"
  | "commodity-basket"
  | "other";

export interface DerivFamilyProfile {
  family: DerivFamily;
  label: string;
  /** What the analysis focuses on for this family. */
  focus: readonly string[];
  /** Warnings shown alongside every analysis of this family. */
  cautions: readonly string[];
}

export const DERIV_FAMILY_PROFILES: readonly DerivFamilyProfile[] = [
  {
    family: "volatility",
    label: "Volatility Indices",
    focus: ["Market structure", "Trend continuation", "Displacement", "FVG formation and mitigation", "Volatility-adjusted stops", "Swing liquidity", "Multi-timeframe alignment"],
    cautions: [],
  },
  {
    family: "volatility-1s",
    label: "Volatility (1s) Indices",
    focus: ["Same as Volatility Indices, at one-second tick rate", "Tick-level structure"],
    cautions: ["Faster ticks mean wider practical stops on low timeframes."],
  },
  {
    family: "boom-crash",
    label: "Boom and Crash",
    focus: ["Directional drift", "Spike identification", "Pre-spike movement", "Swing structure", "Displacement", "Reversal vs continuation", "Sudden-move risk"],
    cautions: ["Spike timing is never predicted from average tick frequency.", "Stops can be jumped by a single spike."],
  },
  {
    family: "step",
    label: "Step Indices",
    focus: ["Step-based movement", "Swing structure", "Range behaviour", "Breakouts and pullbacks", "Continuation", "FVGs and structural levels"],
    cautions: [],
  },
  {
    family: "jump",
    label: "Jump Indices",
    focus: ["Volatility expansion", "Sudden directional jumps", "Post-jump behaviour", "Structural breaks", "Risk-adjusted entries"],
    cautions: ["Jumps can gap through stop levels."],
  },
  {
    family: "range-break",
    label: "Range Break",
    focus: ["Range boundaries", "Support and resistance", "Compression", "Breakout confirmation", "Retests", "Failed breakouts", "New range identification"],
    cautions: [],
  },
  { family: "dex", label: "DEX Indices", focus: ["Profile defined in Stage D"], cautions: [] },
  { family: "drift-switch", label: "Drift Switching Indices", focus: ["Profile defined in Stage D"], cautions: [] },
  { family: "multi-step", label: "Multi Step Indices", focus: ["Profile defined in Stage D"], cautions: [] },
  { family: "skew-step", label: "Skew Step Indices", focus: ["Profile defined in Stage D"], cautions: [] },
  { family: "trek", label: "Trek Indices", focus: ["Profile defined in Stage D"], cautions: [] },
  { family: "hybrid", label: "Hybrid Indices", focus: ["Profile defined in Stage D"], cautions: [] },
  {
    family: "daily-trend",
    label: "Bull and Bear Market Indices",
    focus: ["Directional drift", "Swing structure", "Pullbacks against the drift", "FVGs and structural levels"],
    cautions: ["The drift direction is part of the index design; it does not guarantee any single move."],
  },
  {
    family: "forex-basket",
    label: "Forex Basket Indices",
    focus: ["Market structure", "Swing liquidity (chart levels only)", "FVGs", "Multi-timeframe alignment"],
    cautions: ["Open hours come from the Deriv feed; analysis is paused while the basket is closed."],
  },
  {
    family: "commodity-basket",
    label: "Commodity Basket Indices",
    focus: ["Market structure", "Swing liquidity (chart levels only)", "FVGs", "Multi-timeframe alignment"],
    cautions: ["Open hours come from the Deriv feed; analysis is paused while the basket is closed."],
  },
  { family: "other", label: "Other synthetics", focus: ["Profile defined when discovered"], cautions: [] },
];

export function familyProfile(family: DerivFamily): DerivFamilyProfile {
  const found = DERIV_FAMILY_PROFILES.find((p) => p.family === family);
  if (!found) throw new Error(`Unknown Deriv family: ${family}`);
  return found;
}

export interface DerivInstrumentSummary {
  market: "deriv";
  /** Display name as returned by the API, e.g. "Volatility 75 Index". */
  name: string;
  family: DerivFamily;
  /** API symbol, filled from active_symbols in Stage A. */
  apiSymbol: string | null;
  displayDecimals: number;
}

export type InstrumentSummary = ForexInstrument | DerivInstrumentSummary;

export function instrumentName(inst: InstrumentSummary): string {
  return inst.market === "forex" ? inst.symbol : inst.name;
}

export function formatPrice(value: number, decimals: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function marketOf(inst: InstrumentSummary): MarketKind {
  return inst.market;
}
