"use client";

import type { Candle, DiscoveredInstrument, FeedStatus, Tick } from "@ict/market-data";
import type { Analysis, MultiTimeframe } from "@ict/ict-engine";
import type { ModelResult } from "@ict/ict-models";
import type { AnalystAnswer, ScreenshotReading } from "@ict/ai-analyst";

/** All calls go through the web origin (/api → API server). */
async function get<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: "same-origin", cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status);
  return body;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(json.error ?? `Request failed (${res.status})`, res.status);
  return json;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface Health {
  status: string;
  stage: number;
  mode: string;
  feed: FeedStatus;
  storage: "postgres" | "memory";
  auth: "configured" | "not_configured";
}

export interface CandlesResponse {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  decimals?: number;
  provenance: "historical" | "aggregated" | "stale";
  source: "provider" | "storage";
  warning?: string | null;
  validation?: { ok: boolean; removed: number; warnings: Array<{ detail: string }>; errors: Array<{ detail: string }> };
}

export const api = {
  health: () => get<Health>("/health"),
  me: () => get<{ email: string; role: string } | null>("/auth/me"),
  instruments: (market: "forex" | "deriv") =>
    get<{ instruments: DiscoveredInstrument[]; source: string; warning: string | null }>(`/instruments?market=${market}`),
  candles: (symbol: string, tf: string, count = 300) => get<CandlesResponse>(`/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&count=${count}`),
  analysis: (symbol: string, tf: string, count = 300) =>
    get<{ series: CandlesResponse; analysis: Analysis; market: string; notes: string[] }>(`/analysis?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&count=${count}`),
  mtf: (symbol: string) => get<{ mtf: MultiTimeframe; missing: Array<{ timeframe: string }>; stale: boolean }>(`/analysis/mtf?symbol=${encodeURIComponent(symbol)}`),
  setups: (symbol: string) => get<{ results: Array<ModelResult & { derivStatus?: string }>; asOf: number | null; stale: boolean; missing: Array<{ timeframe: string }> }>(`/setups?symbol=${encodeURIComponent(symbol)}`),
  ticks: (symbol: string, count = 500) => get<{ ticks: Tick[] }>(`/ticks?symbol=${encodeURIComponent(symbol)}&count=${count}`),
  aiStatus: () => get<{ configured: boolean; model: string | null }>("/ai/status"),
  aiAsk: (symbol: string, question: string, history: Array<{ role: "user" | "assistant"; text: string }>) => post<AnalystAnswer & { asOf: number | null; stale: boolean; provenance: string }>("/ai/ask", { symbol, question, history }),
  aiScreenshot: (imageBase64: string, mediaType: string, note: string) => post<ScreenshotReading>("/ai/screenshot", { imageBase64, mediaType, note }),
  async login(email: string, password: string) {
    const res = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }), credentials: "same-origin" });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new ApiError(body.error ?? "Sign-in failed", res.status);
  },
  logout: () => fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }),
};

/** Opens the server-sent tick stream. Returns a close function. */
export function openTickStream(symbols: string[], onTick: (t: Tick) => void, onStatus?: (s: FeedStatus) => void): () => void {
  if (!symbols.length) return () => undefined;
  const es = new EventSource(`/api/stream?symbols=${encodeURIComponent(symbols.join(","))}`);
  es.addEventListener("tick", (e) => onTick(JSON.parse((e as MessageEvent).data) as Tick));
  if (onStatus) es.addEventListener("status", (e) => onStatus(JSON.parse((e as MessageEvent).data) as FeedStatus));
  return () => es.close();
}
