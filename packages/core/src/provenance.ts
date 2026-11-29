/**
 * Every price or analysis value shown in the app carries a provenance tag,
 * so demo data, AI estimates and stale feeds can never pass for live data.
 */
export type Provenance =
  | "live"
  | "delayed"
  | "stale"
  | "unavailable"
  | "historical"
  | "aggregated"
  | "demo"
  | "ai-estimate";

export interface ProvenanceInfo {
  label: string;
  description: string;
  /** True when the value must never be used for a trading decision. */
  notForTrading: boolean;
}

export const PROVENANCE: Record<Provenance, ProvenanceInfo> = {
  live: { label: "LIVE", description: "Streaming from the connected provider.", notForTrading: false },
  delayed: { label: "DELAYED", description: "Provider data with a known delay.", notForTrading: false },
  stale: { label: "STALE", description: "No update received within the expected interval.", notForTrading: true },
  unavailable: { label: "UNAVAILABLE", description: "The provider could not be reached.", notForTrading: true },
  historical: { label: "HISTORICAL", description: "Stored historical data from the provider.", notForTrading: false },
  aggregated: { label: "AGGREGATED", description: "Candles built from provider ticks.", notForTrading: false },
  demo: { label: "DEMO DATA", description: "Generated for interface design. Not real prices.", notForTrading: true },
  "ai-estimate": {
    label: "AI VISUAL ESTIMATE",
    description: "Read from a screenshot by AI. Not market data.",
    notForTrading: true,
  },
};

/** Wraps a value with its provenance. */
export interface Tagged<T> {
  value: T;
  provenance: Provenance;
  /** ISO timestamp of when the value was produced. */
  asOf: string;
}
