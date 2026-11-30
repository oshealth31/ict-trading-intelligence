import { NATIVE_GRANULARITY, ProviderError, type Candle, type MarketDataProvider, type SeriesKind } from "@ict/market-data";
import type { Store } from "./db";

export interface LoadedSeries {
  symbol: string;
  timeframe: string;
  kind: SeriesKind | null;
  decimals?: number;
  candles: Candle[];
  provenance: "historical" | "aggregated" | "stale";
  source: "provider" | "storage";
  warning?: string | null;
  validation?: unknown;
  storedAt?: string | null;
}

export type SeriesResult = { ok: true; data: LoadedSeries } | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Loads candles from the provider (storing closed bars), or falls back to
 * stored bars labelled "stale" when the feed is down. Results are cached
 * briefly so the multi-timeframe view does not hammer the provider.
 */
export function createSeriesLoader(provider: MarketDataProvider, store: Store, opts: { cacheMs?: number; now?: () => number; persistEveryMs?: number } = {}) {
  const cacheMs = opts.cacheMs ?? 20_000;
  const now = opts.now ?? (() => Date.now());
  const cache = new Map<string, { at: number; result: SeriesResult; ttl?: number }>();
  // Closed bars are stored for the "feed down" fallback, but at most this often per
  // series, so a free serverless database can sleep between visits.
  const persistEvery = opts.persistEveryMs ?? 30 * 60_000;
  const persistedAt = new Map<string, number>();

  /**
   * For analysis of closed bars only: closed bars cannot change before the
   * next bar of that timeframe closes, so the series is kept until then
   * (capped at 30 minutes). Monthly and weekly bars are built from daily
   * ones, so they follow the daily boundary. This keeps the feed's request
   * allowance for what actually changed (Deriv rate-limits ticks_history).
   */
  const closedTtl = (tf: string): number => {
    const g = NATIVE_GRANULARITY[tf] ?? 86400; // W and M follow the daily close
    const t = now() / 1000;
    const nextClose = (Math.floor(t / g) + 1) * g;
    return Math.min((nextClose - t + 2) * 1000, 30 * 60_000);
  };

  return async function load(symbol: string, tf: string, count: number, opts: { closedOnly?: boolean } = {}): Promise<SeriesResult> {
    const closedOnly = !!opts.closedOnly && cacheMs > 0;
    const key = `${symbol}|${tf}|${count}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < (closedOnly && hit.result.ok && hit.result.data.source === "provider" ? Math.max(cacheMs, hit.ttl ?? 0) : cacheMs)) return hit.result;

    let result: SeriesResult;
    try {
      const series = await provider.getCandles(symbol, tf, { count });
      const kind = series.kind === "aggregated" ? "aggregated" : "historical";
      const pk = `${symbol}|${tf}`;
      if (now() - (persistedAt.get(pk) ?? -Infinity) >= persistEvery) {
        persistedAt.set(pk, now());
        await store.upsertCandles(symbol, tf, kind, provider.name, series.candles).catch(() => 0);
      }
      result = { ok: true, data: { ...series, provenance: kind, source: "provider" } };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (e instanceof ProviderError && !["unavailable", "disconnected", "timeout"].includes(e.code)) {
        return { ok: false, status: 400, body: { error: reason, code: e.code } };
      }
      const stored = await store.getCandles(symbol, tf, count);
      if (!stored.candles.length) {
        return { ok: false, status: 503, body: { error: "Market data unavailable and nothing stored for this request.", detail: reason, provenance: "unavailable" } };
      }
      result = {
        ok: true,
        data: {
          symbol,
          timeframe: tf,
          kind: stored.kind,
          candles: stored.candles,
          provenance: "stale",
          source: "storage",
          storedAt: stored.lastIngestedAt?.toISOString() ?? null,
          warning: `Feed unavailable (${reason}). Showing stored bars only; the latest bars may be missing.`,
        },
      };
    }
    cache.set(key, { at: now(), result, ttl: closedTtl(tf) });
    return result;
  };
}
