import type { TickReport } from "./ticks";
import type { TradingHours } from "./trading-times";
import type { DerivFamily, MarketKind } from "@ict/core";

/** A single price update from the provider. Times are UTC epoch seconds. */
export interface Tick {
  symbol: string;
  epoch: number;
  quote: number;
  bid?: number;
  ask?: number;
  /** True for a tick fetched from history to fill a reconnect gap. */
  backfill?: boolean;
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
  /** For bars built from ticks: how many ticks the bar holds. */
  ticks?: number;
  /** For tick bars: epoch of the bar's last tick. */
  end?: number;
}

/**
 * What kind of data a series is. These are never mixed or relabelled:
 * - historical: candles returned by the provider for a native granularity
 * - aggregated: candles built by us from provider ticks or candles
 * - ticks: raw tick history
 */
export type SeriesKind = "historical" | "aggregated" | "ticks";

export interface CandleSeries {
  /** For bars built from ticks: what the ticks looked like. */
  tickReport?: TickReport;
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
  /** Ticks between two times (or the newest maxTicks), paged and cleaned. */
  getTickRange(symbol: string, opts: TickRangeOptions): Promise<TickRange>;
  /** Tick bars ("100T") or seconds bars ("15S") built from tick history. */
  getTickCandles(symbol: string, timeframe: string, opts?: { count?: number; isOpen?: (epoch: number) => boolean }): Promise<CandleSeries>;
  getTradingHours(): Promise<TradingHours>;
  /** Called when ticks missed during a disconnect could not all be recovered. */
  onTickGap(listener: (g: TickStreamGap) => void): () => void;
  tickHealth(): TickSubscriptionHealth[];
  /** Multiplier contract terms for an index (contracts_for); null if not offered. */
  getMultiplierSpec?(symbol: string): Promise<MultiplierContractSpec | null>;
  /** Price a contract without buying it (public proposal). */
  previewContract?(params: Record<string, unknown>): Promise<Record<string, unknown>>;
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

export interface TickRangeOptions {
  /** Epoch seconds; omit to take the newest maxTicks. */
  start?: number;
  /** Epoch seconds; omit for "latest". */
  end?: number;
  /** Safety cap (default 20,000, max 50,000). */
  maxTicks?: number;
  isOpen?: (epoch: number) => boolean;
  /** Pause between history requests (long background loads stay well inside Deriv's limits). */
  pageDelayMs?: number;
}

export interface TickRange {
  symbol: string;
  ticks: Tick[];
  decimals: number | null;
  report: TickReport;
  /** Provider requests used (each returns at most 5,000 ticks). */
  pages: number;
  /** True when maxTicks stopped the fetch before start was reached. */
  truncated: boolean;
}

export interface TickStreamGap {
  symbol: string;
  /** Last tick received before the drop. */
  from: number;
  /** First tick recovered or received after it. */
  to: number;
  reason: "backfill-limit" | "backfill-failed";
  detail: string;
}

export interface TickSubscriptionHealth {
  symbol: string;
  lastEpoch: number | null;
  /** Seconds since the last tick arrived (by our clock). */
  ageSec: number | null;
  resubscribes: number;
  backfilledTicks: number;
  lastGap: TickStreamGap | null;
}

export interface MultiplierContractSpec {
  symbol: string;
  multipliers: number[];
  /**
   * Stake limits when contracts_for gives them. The live feed (checked
   * 30 Nov 2026) omits them on multiplier entries: they come from the
   * proposal's contract_details instead.
   */
  minStake: number | null;
  maxStake: number | null;
  /** Deriv's default stake for the contract, a safe value to ask a quote with. */
  defaultStake: number | null;
  /** Deal cancellation periods offered, e.g. ["5m", "60m"]. */
  cancellation: string[];
  /** Which directions are offered. */
  types: Array<"MULTUP" | "MULTDOWN">;
}
