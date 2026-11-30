"use client";

import type { Candle, DiscoveredInstrument, FeedStatus, Tick } from "@ict/market-data";
import type { Analysis, MultiTimeframe } from "@ict/ict-engine";
import type { ModelResult } from "@ict/ict-models";
import type { AnalystAnswer, ScreenshotReading } from "@ict/ai-analyst";
import type { RiskEvaluation, RiskProfile, RiskSummary, SizeResult } from "@ict/risk";
import type { BlackoutRules, CalendarEvent, Impact, NewsWindow } from "@ict/calendar";
import type { BacktestReport, SimTrade, Stats, TickReport } from "@ict/backtest";

export type Verdict = "validated" | "inconclusive" | "negative" | "insufficient";

export interface BacktestRun {
  id: string;
  apiSymbol: string;
  market: "forex" | "deriv";
  params: { models: string[]; bars: number; costPrice: number; costLabel: string; execution?: "bars" | "ticks"; days?: number };
  status: "queued" | "loading" | "running" | "done" | "failed";
  progress: number;
  error: string | null;
  periodFrom: number | null;
  periodTo: number | null;
  /** Bar runs: BacktestReport; synthetic tick runs (Stage G): TickReport. */
  report: (BacktestReport | TickReport) | null;
  trades: Array<SimTrade & { outcome: string; multiplier?: number | null; slippageR?: number | null; regime?: string | null; fillPrice?: number | null }> | null;
  notes: string[];
  drawings: unknown[];
  createdAt: number;
  finishedAt: number | null;
  queuePosition?: number;
}

export interface JournalEntry {
  planFollowed: boolean | null;
  emotionBefore: string | null;
  emotionAfter: string | null;
  mistakes: string[];
  lessons: string;
  rating: number | null;
  tags: string[];
  notes: string;
}

export interface JournalTrade extends TradeRow {
  market: "forex" | "deriv";
  modelId: string | null;
  notes: string;
  journal: JournalEntry;
  screenshots: Array<{ id: string; mediaType: string; bytes: number; caption: string; createdAt: number }>;
}

export interface JournalResponse {
  trades: JournalTrade[];
  stats: {
    overall: Stats;
    closedTrades: number;
    openTrades: number;
    byModel: Array<{ key: string; stats: Stats }>;
    bySession: Array<{ key: string; stats: Stats }>;
    byWeekday: Array<{ key: string; stats: Stats }>;
    byPlan: Array<{ key: string; stats: Stats }>;
    byMistake: Array<{ key: string; stats: Stats }>;
    byEmotion: Array<{ key: string; stats: Stats }>;
    planFollowedRate: number | null;
    journaled: number;
  };
  emotions: string[];
  mistakes: string[];
  timezone: string;
  accountCurrency: string;
}

export interface CalendarSource {
  key: string;
  name: string;
  url: string;
  state: "live" | "cached" | "snapshot" | "schedule" | "unavailable";
  fetchedAt: number | null;
  detail: string;
}

export interface CalendarResponse {
  applicable: true;
  now: number;
  events: CalendarEvent[];
  windows: NewsWindow[];
  rules: BlackoutRules;
  sources: CalendarSource[];
  notes: string[];
}

export interface NotificationRow {
  id: string;
  kind: string;
  severity: "info" | "warning" | "important";
  title: string;
  body: string;
  symbol: string | null;
  data: Record<string, unknown>;
  createdAt: number;
  readAt: number | null;
}

export interface AlertSettings {
  enabled: boolean;
  watchlist: string[];
  timeframe: "5M" | "15M" | "1H";
  kinds: Record<string, boolean>;
  models: string[];
  approachAtr: number;
  newsLeadMinutes: number;
  newsMinImpact: "high" | "medium";
  channels: string[];
}

export interface AlertSettingsResponse {
  settings: AlertSettings;
  kinds: Array<{ id: string; label: string }>;
  models: Array<{ id: string; name: string }>;
  channels: Array<{ id: string; name: string; configured: boolean; hint: string }>;
  watcher: { running: boolean; intervalMs: number; lastRun: { at: number; checked: string[]; skipped: Array<{ symbol: string; reason: string }>; created: number; channelErrors: string[] } | null };
}

export interface TradeRow {
  id: string;
  apiSymbol: string;
  symbol: string;
  direction: "long" | "short";
  lots: number;
  entry: number;
  stop: number;
  target: number | null;
  exit: number | null;
  riskAmount: number;
  pnl: number | null;
  openedAt: number;
  closedAt: number | null;
  market?: "forex" | "deriv";
  /** Synthetic trades: the multiplier contract (lots holds the stake). */
  contract?: { type: "MULTUP" | "MULTDOWN"; multiplier: number; stake: number; commission: number; worstCase: number } | null;
}

export interface MultiplierOption {
  multiplier: number;
  stake: number;
  commission: number;
  stopLossAmount: number;
  takeProfitAmount: number | null;
  worstCase: number;
  stopFraction: number;
  ok: boolean;
  reason: string;
}

export interface SyntheticSizeResponse {
  market: "deriv";
  family: string | null;
  currency: string;
  riskAmount: number;
  maxWorstCase: number;
  sizing: { contractType: "MULTUP" | "MULTDOWN"; options: MultiplierOption[]; chosen: MultiplierOption | null; notes: string[] };
  quote: { at: number; spot: number; commission: number; stopLossPrice: number | null; takeProfitPrice: number | null; stopOutPrice: number | null; stopDistance: { deriv: number | null; plan: number } } | null;
  evaluation: RiskEvaluation;
  notes: string[];
}

/** All calls go through the web origin (/api → API server). */
export interface CatalogueChanges {
  added: string[];
  removed: string[];
  suspended: string[];
  resumed: string[];
}

export interface ConceptResult {
  key: string;
  label: string;
  question: string;
  horizonBars: number;
  events: number;
  rate: number | null;
  baselineRate: number | null;
  diff: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  holdoutDiff: number | null;
  verdict: "better-than-random" | "worse-than-random" | "no-difference" | "insufficient-data";
  summary: string;
}

export interface ConceptValidationResponse {
  symbol: string;
  timeframe: string;
  family: string | null;
  computedAt: string;
  engineVersion: string;
  provenance: string;
  settingsNotes: string[];
  validation: { bars: number; from: number | null; to: number | null; results: ConceptResult[] };
  note: string;
  cached?: boolean;
}

export interface SyntheticCatalogue {
  source: string;
  refreshedAt: string | null;
  total: number;
  families: Array<{
    family: string;
    label: string;
    cautions: string[];
    count: number;
    open: number;
    suspended: number;
    instruments: Array<{ apiSymbol: string; name: string; decimals: number; isOpen: boolean; isSuspended: boolean; submarket: string; firstSeenAt: string | null; hours: string | null; openNow: boolean | null }>;
  }>;
  notOffered: string[];
  unclassified: Array<{ apiSymbol: string; name: string }>;
  unlisted: Array<{ apiSymbol: string; name: string }>;
  lastChange: { at: string; changes: CatalogueChanges } | null;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: "same-origin", cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status);
  return body;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  return send<T>("POST", path, body);
}

async function send<T>(method: string, path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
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

// ---------- unified dashboard (Stage H) ----------

export interface DashboardWatchlist {
  forex: string[];
  deriv: string[];
}

export interface ForexWatchItem {
  symbol: string;
  market: "forex";
  price: number | null;
  decimals: number | null;
  asOf: number | null;
  stale: boolean;
  htfBias: string | null;
  counts: { confirmed: number; developing: number; noTrade: number; blocked: number };
  highlights: Array<{ modelId: string; modelName: string; status: string; direction: "BUY" | "SELL" | null; rr: number | null; blocked: boolean }>;
  missing: string[];
  error: string | null;
}

export interface DerivWatchItem {
  symbol: string;
  market: "deriv";
  name: string | null;
  family: string | null;
  price: number | null;
  decimals: number | null;
  asOf: number | null;
  stale: boolean;
  openNow: boolean | null;
  htfBias: string | null;
  counts: { confirmed: number; monitoring: number; recommended: number; validatedStrategies: number };
  strategies: Array<{ modelId: string; modelName: string; status: string; direction: "BUY" | "SELL" | null; role: string; validated: boolean; recommended: boolean; reason: string }>;
  spikes: { lastAt: number | null; direction: "up" | "down" | null; count: number; windowBars: number; note: string } | null;
  missing: string[];
  error: string | null;
}

export interface DashboardResponse {
  generatedAt: string;
  buildMs: number;
  cacheSeconds: number;
  cached: boolean;
  watchlist: DashboardWatchlist;
  headline: { forex: string; deriv: string };
  forex: {
    items: ForexWatchItem[];
    news: { available: boolean; error?: string; currencies?: string[]; activeWindow?: NewsWindow | null; nextWindow?: NewsWindow | null; highImpactNext24h?: Array<{ id: string; title: string; currency: string; time: number; timeKnown: boolean }> };
  };
  deriv: {
    items: DerivWatchItem[];
    catalogue: { total: number; suspended: number; families: Record<string, number> };
    validatedPairs: Array<{ symbol: string; modelId: string; runId: string | null }>;
    rules: string[];
  };
  risk: { currency: string; summary: RiskSummary; open: { forex: number; deriv: number }; maxTradesPerDay: number | null } | null;
  backtests: Array<{ id: string; symbol: string; market: "forex" | "deriv"; status: string; createdAt: number; execution: string; trades: number | null; expectancyR: number | null }>;
  alerts: { unread: number; latest: Array<{ id: string; title: string; kind: string; symbol: string | null; createdAt: number; read: boolean }> };
  system: { feed: FeedStatus; storage: string; ticks: { subscriptions: number; staleOver60s: number } };
  notice: string;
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
  /** For bars built from ticks. */
  tickReport?: { kept: number; intervalSec: number | null; gaps: Array<{ from: number; to: number; seconds: number; reason: "missing" | "closed" }> };
}

export const api = {
  health: () => get<Health>("/health"),
  me: () => get<{ email: string; role: string } | null>("/auth/me"),
  catalogue: () => get<SyntheticCatalogue>("/instruments/catalogue"),
  conceptValidation: (symbol: string, tf: string, refresh = false) =>
    get<ConceptValidationResponse>(`/validations/concepts?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}${refresh ? "&refresh=1" : ""}`),
  instruments: (market: "forex" | "deriv") =>
    get<{ instruments: DiscoveredInstrument[]; source: string; warning: string | null }>(`/instruments?market=${market}`),
  candles: (symbol: string, tf: string, count = 300) => get<CandlesResponse>(`/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&count=${count}`),
  analysis: (symbol: string, tf: string, count = 300) =>
    get<{ series: CandlesResponse; analysis: Analysis; market: string; notes: string[]; conceptValidation?: ConceptValidationResponse | null }>(`/analysis?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&count=${count}`),
  mtf: (symbol: string) => get<{ mtf: MultiTimeframe; missing: Array<{ timeframe: string }>; stale: boolean }>(`/analysis/mtf?symbol=${encodeURIComponent(symbol)}`),
  setups: (symbol: string) =>
    get<{
      results: Array<ModelResult & { derivStatus?: string; role?: "recommend" | "evaluate-only"; recommendation?: { allowed: boolean; reason: string }; validation?: { verdict: Verdict; reason: string; trades: number; runId: string | null; updatedAt: number } | null }>;
      family?: string | null;
      excluded?: Array<{ modelId: string; modelName: string; reason: string }>;
      asOf: number | null;
      stale: boolean;
      missing: Array<{ timeframe: string }>;
    }>(`/setups?symbol=${encodeURIComponent(symbol)}`),
  ticks: (symbol: string, count = 500) => get<{ ticks: Tick[] }>(`/ticks?symbol=${encodeURIComponent(symbol)}&count=${count}`),
  aiStatus: () => get<{ configured: boolean; model: string | null }>("/ai/status"),
  aiAsk: (symbol: string, question: string, history: Array<{ role: "user" | "assistant"; text: string }>) => post<AnalystAnswer & { asOf: number | null; stale: boolean; provenance: string }>("/ai/ask", { symbol, question, history }),
  aiScreenshot: (imageBase64: string, mediaType: string, note: string) => post<ScreenshotReading>("/ai/screenshot", { imageBase64, mediaType, note }),
  riskProfile: () => get<RiskProfile>("/risk/profile"),
  saveRiskProfile: (p: Partial<RiskProfile>) => send<RiskProfile>("PUT", "/risk/profile", p),
  riskStatus: () => get<{ profile: RiskProfile; summary: RiskSummary; open: TradeRow[]; recent: TradeRow[] }>("/risk/status"),
  riskSize: (b: { symbol: string; entry: number; stop: number; target?: number | null; riskPct?: number }) => post<{ size: SizeResult; evaluation: RiskEvaluation; profile: RiskProfile; ratesUsed: Record<string, number> }>("/risk/size", b),
  logTrade: (b: { symbol: string; direction: "long" | "short"; lots: number; entry: number; stop: number; target?: number | null }) => post<TradeRow>("/trades", b),
  closeTrade: (id: string, exit: number, pnl?: number | null) => post<TradeRow>(`/trades/${id}/close`, pnl === undefined || pnl === null ? { exit } : { exit, pnl }),
  riskSizeSynthetic: (b: { symbol: string; entry: number; stop: number; target?: number | null; riskPct?: number }) => post<SyntheticSizeResponse>("/risk/size", b),
  logSyntheticTrade: (b: { symbol: string; direction: "long" | "short"; stake: number; multiplier: number; entry: number; stop: number; target?: number | null; commission?: number }) => post<TradeRow>("/trades", b),
  calendar: (from: number, to: number, currencies: string[], impact: Impact) => get<CalendarResponse>(`/calendar?from=${from}&to=${to}&currency=${currencies.join(",")}&impact=${impact}`),
  saveBlackout: (rules: BlackoutRules) => send<BlackoutRules>("PUT", "/calendar/blackout", rules),
  addEvent: (e: { title: string; currency: string; impact: Impact; time: number; previous?: string; forecast?: string; actual?: string; sourceUrl?: string; note?: string }) => post<{ id: string }>("/calendar/events", e),
  updateEvent: (id: string, patch: { previous?: string; forecast?: string; actual?: string; note?: string }) => send<{ id: string }>("PATCH", `/calendar/events/${id}`, patch),
  deleteEvent: (id: string) => send<{ ok: boolean }>("DELETE", `/calendar/events/${id}`, {}),
  startBacktest: (b: { symbol: string; models: string[]; bars: number; costPips?: number; costPoints?: number; execution?: "bars" | "ticks"; days?: number }) => post<BacktestRun>("/backtests", b),
  backtests: () => get<{ runs: BacktestRun[] }>("/backtests"),
  backtest: (id: string) => get<BacktestRun>(`/backtests/${id}`),
  backtestBars: (id: string) => get<{ bars: number[][]; decimals: number | null }>(`/backtests/${id}/bars`),
  saveDrawings: (id: string, drawings: unknown[]) => send<{ drawings: unknown[] }>("PUT", `/backtests/${id}/drawings`, { drawings }),
  deleteBacktest: (id: string) => send<{ ok: boolean }>("DELETE", `/backtests/${id}`, {}),
  journal: (from: number, to: number) => get<JournalResponse>(`/journal?from=${from}&to=${to}`),
  saveJournal: (id: string, patch: Partial<JournalEntry>) => send<JournalTrade>("PATCH", `/journal/${id}`, patch),
  addScreenshot: (id: string, imageBase64: string, mediaType: string, caption = "") => post<{ id: string }>(`/journal/${id}/screenshots`, { imageBase64, mediaType, caption }),
  deleteScreenshot: (id: string) => send<{ ok: boolean }>("DELETE", `/journal/screenshots/${id}`, {}),
  dashboard: (refresh = false) => get<DashboardResponse>(`/dashboard${refresh ? "?refresh=1" : ""}`),
  dashboardWatchlist: () => get<{ watchlist: DashboardWatchlist; max: number }>("/dashboard/watchlist"),
  saveDashboardWatchlist: (w: Partial<DashboardWatchlist>) => send<{ watchlist: DashboardWatchlist; max: number }>("PUT", "/dashboard/watchlist", w),
  notifications: (limit = 30) => get<{ items: NotificationRow[]; unread: number }>(`/notifications?limit=${limit}`),
  markRead: (ids: string[] | "all") => post<{ unread: number }>("/notifications/read", { ids }),
  alertSettings: () => get<AlertSettingsResponse>("/alerts/settings"),
  saveAlertSettings: (s: Partial<AlertSettings>) => send<AlertSettings>("PUT", "/alerts/settings", s),
  runAlerts: () => post<{ created: number; checked: string[]; skipped: Array<{ symbol: string; reason: string }> }>("/alerts/run", {}),
  async login(email: string, password: string) {
    const res = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }), credentials: "same-origin" });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new ApiError(body.error ?? "Sign-in failed", res.status);
  },
  changePassword: (current: string, next: string) => post<{ ok: boolean }>("/auth/password", { current, next }),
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
