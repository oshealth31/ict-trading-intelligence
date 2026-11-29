/**
 * Market environments. Forex and Deriv synthetic indices are analysed as
 * different environments: features that only make sense for one of them
 * are switched off for the other rather than silently reused.
 */
export type MarketKind = "forex" | "deriv";

export interface MarketFeatures {
  /** Asian / London / New York sessions and ICT kill zones. */
  sessions: boolean;
  /** Economic calendar and news blackout windows. */
  economicCalendar: boolean;
  /** Pip-based (Forex) or contract-based (Deriv) risk maths. */
  riskModel: "pip" | "contract";
  /** Per-family analytical profiles (Volatility, Boom/Crash, ...). */
  instrumentProfiles: boolean;
  /** Tick-level charts and analysis. */
  tickCharts: boolean;
  /** Setup statuses available in this market. */
  statuses: readonly string[];
}

export const FOREX_SETUP_STATUSES = [
  "Waiting for setup",
  "Potential setup",
  "Awaiting confirmation",
  "Confirmed setup",
  "Active trade",
  "Target reached",
  "Stop loss reached",
  "Setup invalidated",
  "No trade",
] as const;

export const DERIV_SETUP_STATUSES = ["Monitoring", "Confirmed setup", "No trade"] as const;

export type ForexSetupStatus = (typeof FOREX_SETUP_STATUSES)[number];
export type DerivSetupStatus = (typeof DERIV_SETUP_STATUSES)[number];

export const MARKET_FEATURES: Record<MarketKind, MarketFeatures> = {
  forex: {
    sessions: true,
    economicCalendar: true,
    riskModel: "pip",
    instrumentProfiles: false,
    tickCharts: false,
    statuses: FOREX_SETUP_STATUSES,
  },
  deriv: {
    sessions: false,
    economicCalendar: false,
    riskModel: "contract",
    instrumentProfiles: true,
    tickCharts: true,
    statuses: DERIV_SETUP_STATUSES,
  },
};

export const MARKET_LABEL: Record<MarketKind, string> = {
  forex: "FOREX",
  deriv: "DERIV SYNTHETIC",
};

export const FOREX_TIMEFRAMES = ["M", "W", "D", "4H", "1H", "15M", "5M", "1M"] as const;
export const DERIV_TIMEFRAMES = ["M", "W", "D", "4H", "1H", "30M", "15M", "5M", "1M", "Ticks"] as const;

export function timeframesFor(market: MarketKind): readonly string[] {
  return market === "forex" ? FOREX_TIMEFRAMES : DERIV_TIMEFRAMES;
}

export function isMarketKind(value: unknown): value is MarketKind {
  return value === "forex" || value === "deriv";
}
