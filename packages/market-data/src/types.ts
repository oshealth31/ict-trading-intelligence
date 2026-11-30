import type { DerivFamily, MarketKind } from "@ict/core";

/** A single price update from the provider. Times are UTC epoch seconds. */
export interface Tick {
  symbol: string;
  epoch: number;
  quote: number;
  bid?: number;
  ask?: number;
}

export interface Candle {
  /** Bar open time, UTC epoch seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /**
   * False for the bar still forming at fetch time. Analysis must treat an
   * incomplete bar as not yet known (no look-ahead, no repainting).
   */
  complete: boolean;
}

/**
 * What kind of data a series is. These are never mixed or relabelled:
 * - historical: candles returned by the provider for a native granularity
 * - aggregated: candles built by us from provider ticks or candles
 * - ticks: raw tick history
 */
export type SeriesKind = "historical" | "aggregated" | "ticks";

export interface CandleSeries {
  symbol: string;
  timeframe: string;
  kind: SeriesKind;
  /** Display decimals reported by the provider. */
  decimals: number;
  candles: Candle[];
  fetchedAt: number;
  validation: ValidationReport;
}

export interface ValidationIssue {
  index: number;
  code: "non_finite" | "high_below_body" | "low_above_body" | "out_of_order" | "duplicate_time" | "gap" | "misaligned";
  detail: string;
}

export interface ValidationReport {
  ok: boolean;
  /** Issues that make a bar unusable; such bars are removed. */
  errors: ValidationIssue[];
  /** Issues worth showing but not fatal (e.g. gaps over a weekend). */
  warnings: ValidationIssue[];
  removed: number;
}

export type FeedState = "idle" | "connecting" | "connected" | "reconnecting" | "unavailable" | "closed";

export interface FeedStatus {
  state: FeedState;
  provider: string;
  since: number;
  lastMessageAt: number | null;
  reconnectAttempts: number;
  lastError: string | null;
}

export interface DiscoveredInstrument {
  /** Provider symbol, e.g. "frxEURUSD" or a synthetic code. */
  apiSymbol: string;
  /** Provider display name. */
  name: string;
  market: MarketKind;
  /** Forex: our symbol ("EUR/USD") when it is one of the supported pairs. */
  forexSymbol: string | null;
  family: DerivFamily | null;
  decimals: number;
  isOpen: boolean;
  isSuspended: boolean;
  rawMarket: string;
  rawSubmarket: string;
  /** False once a later discovery no longer lists it (kept, never deleted). */
  listed?: boolean;
  /** ISO time it first appeared in a discovery run. */
  firstSeenAt?: string;
}

/** The provider contract every data source implements. */
export interface MarketDataProvider {
  readonly name: string;
  status(): FeedStatus;
  discoverInstruments(): Promise<DiscoveredInstrument[]>;
  getCandles(symbol: string, timeframe: string, opts?: { count?: number; end?: number }): Promise<CandleSeries>;
  getTicks(symbol: string, opts?: { count?: number; end?: number }): Promise<Tick[]>;
  subscribeTicks(symbol: string, onTick: (t: Tick) => void): () => void;
  onStatus(listener: (s: FeedStatus) => void): () => void;
  close(): void;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
