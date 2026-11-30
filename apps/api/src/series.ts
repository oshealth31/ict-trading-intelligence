import { ProviderError, type Candle, type MarketDataProvider, type SeriesKind } from "@ict/market-data";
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
  const cache = new Map<string, { at: number; result: SeriesResult }>();
  // Closed bars are stored for the "feed down" fallback, but at most this often per
  // series, so a free serverless database can sleep between visits.
  const persistEvery = opts.persistEveryMs ?? 30 * 60_000;
  const persistedAt = new Map<string, number>();

  return async function load(symbol: string, tf: string, count: number): Promise<SeriesResult> {
    const key = `${symbol}|${tf}|${count}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < cacheMs) return hit.result;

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
    cache.set(key, { at: now(), result });
    return result;
  };
}
