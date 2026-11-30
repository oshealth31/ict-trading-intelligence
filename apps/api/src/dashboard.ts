/**
 * Unified dashboard (Stage H): one summary of both markets, kept apart.
 *
 * Forex and Deriv synthetics are summarised by different rules:
 * - Forex: ICT model statuses, HTF bias, news windows for the pair's currencies.
 * - Deriv: Monitoring / Confirmed setup / No trade, with "recommended" only
 *   when the setup is confirmed AND the strategy is validated on that index.
 *   No sessions, no news, no spike timing.
 *
 * Everything here summarises what the engine already computed; nothing is
 * invented. A symbol that cannot be evaluated is reported with its error.
 */
import { suddenMoveTimes, type Bar } from "@ict/ict-engine";

export interface DashboardWatchlist {
  forex: string[];
  deriv: string[];
}

export const DEFAULT_DASHBOARD_WATCHLIST: DashboardWatchlist = {
  forex: ["frxEURUSD", "frxGBPUSD", "frxUSDJPY", "frxAUDUSD"],
  deriv: ["R_75", "1HZ75V", "BOOM1000", "CRASH1000", "stpRNG"],
};

/** Each watched symbol loads every timeframe; the free server cannot afford more. */
export const MAX_PER_MARKET = 6;

export function validateDashboardWatchlist(input: unknown, current: DashboardWatchlist): { ok: true; value: DashboardWatchlist } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "Send { forex: [...], deriv: [...] }." };
  const src = input as Record<string, unknown>;
  const out: DashboardWatchlist = { forex: [...current.forex], deriv: [...current.deriv] };
  for (const market of ["forex", "deriv"] as const) {
    if (src[market] === undefined) continue;
    if (!Array.isArray(src[market])) return { ok: false, error: `${market} must be a list of symbols.` };
    const list = [...new Set((src[market] as unknown[]).map(String))];
    if (list.length > MAX_PER_MARKET) return { ok: false, error: `At most ${MAX_PER_MARKET} ${market === "forex" ? "Forex pairs" : "synthetic indices"} (each one loads every timeframe).` };
    if (list.some((s) => !/^\w{2,30}$/.test(s))) return { ok: false, error: `${market} contains an invalid symbol.` };
    const isForex = (s: string) => s.startsWith("frx");
    if (market === "forex" && list.some((s) => !isForex(s))) return { ok: false, error: "The Forex list takes Forex pairs only (frx…)." };
    if (market === "deriv" && list.some(isForex)) return { ok: false, error: "The synthetic list takes Deriv synthetic indices only." };
    out[market] = list;
  }
  return { ok: true, value: out };
}

/** Runs fn over items with at most `limit` at once, keeping order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---------- shapes the summarisers read (a subset of the API's evaluation) ----------

export interface EvaluatedResult {
  modelId: string;
  modelName: string;
  status: string;
  direction: "BUY" | "SELL" | null;
  plan: { rr: number | null } | null;
  statisticallyValidated: boolean;
  risk?: unknown;
  derivStatus?: string;
  role?: string;
  recommendation?: { allowed: boolean; reason: string };
}

const FOREX_ORDER = ["Active trade", "Confirmed setup", "Awaiting confirmation", "Potential setup"];

export interface ForexHighlight {
  modelId: string;
  modelName: string;
  status: string;
  direction: "BUY" | "SELL" | null;
  rr: number | null;
  blocked: boolean;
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
  highlights: ForexHighlight[];
  missing: string[];
  error: string | null;
}

export function summariseForex(input: { symbol: string; ok: boolean; error?: string | null; price?: number | null; decimals?: number | null; asOf?: number | null; stale?: boolean; htfBias?: string | null; missing?: string[]; results?: EvaluatedResult[] }): ForexWatchItem {
  const results = input.results ?? [];
  const isBlocked = (r: EvaluatedResult) => !!(r.risk && typeof r.risk === "object" && (r.risk as { blocked?: boolean }).blocked);
  const highlights = results
    .filter((r) => FOREX_ORDER.includes(r.status))
    .sort((a, b) => FOREX_ORDER.indexOf(a.status) - FOREX_ORDER.indexOf(b.status))
    .map((r) => ({ modelId: r.modelId, modelName: r.modelName, status: r.status, direction: r.direction, rr: r.plan?.rr ?? null, blocked: isBlocked(r) }));
  return {
    symbol: input.symbol,
    market: "forex",
    price: input.price ?? null,
    decimals: input.decimals ?? null,
    asOf: input.asOf ?? null,
    stale: !!input.stale,
    htfBias: input.htfBias ?? null,
    counts: {
      confirmed: results.filter((r) => r.status === "Confirmed setup" || r.status === "Active trade").length,
      developing: results.filter((r) => r.status === "Potential setup" || r.status === "Awaiting confirmation").length,
      noTrade: results.filter((r) => r.status === "No trade").length,
      blocked: results.filter(isBlocked).length,
    },
    highlights,
    missing: input.missing ?? [],
    error: input.ok ? null : (input.error ?? "Could not be evaluated."),
  };
}

export interface DerivStrategyLine {
  modelId: string;
  modelName: string;
  status: string;
  direction: "BUY" | "SELL" | null;
  role: string;
  validated: boolean;
  recommended: boolean;
  reason: string;
}

export interface SpikeSummary {
  /** Bar-open time of the latest sudden move in the window, epoch seconds. */
  lastAt: number | null;
  direction: "up" | "down" | null;
  /** Sudden moves seen in the window. */
  count: number;
  windowBars: number;
  note: string;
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
  strategies: DerivStrategyLine[];
  spikes: SpikeSummary | null;
  missing: string[];
  error: string | null;
}

const SPIKE_FAMILIES = new Set(["boom-crash", "jump"]);

/**
 * Records the sudden moves already printed on the 1-minute chart. It says
 * when the last one happened; it never estimates when the next one will.
 */
export function spikeSummary(bars1m: Bar[], multiple = 6): SpikeSummary {
  const times = suddenMoveTimes(bars1m, multiple);
  const hits = bars1m.filter((b) => times.has(b.time));
  const last = hits[hits.length - 1] ?? null;
  return {
    lastAt: last?.time ?? null,
    direction: last ? (last.close >= last.open ? "up" : "down") : null,
    count: hits.length,
    windowBars: bars1m.length,
    note: "Recorded from closed 1-minute bars. Spikes are random on this index; their timing is never predicted.",
  };
}

export function summariseDeriv(input: { symbol: string; ok: boolean; error?: string | null; name?: string | null; family?: string | null; price?: number | null; decimals?: number | null; asOf?: number | null; stale?: boolean; openNow?: boolean | null; htfBias?: string | null; missing?: string[]; results?: EvaluatedResult[]; bars1m?: Bar[] }): DerivWatchItem {
  const results = input.results ?? [];
  const strategies: DerivStrategyLine[] = results.map((r) => {
    const recommended = !!r.recommendation?.allowed;
    return {
      modelId: r.modelId,
      modelName: r.modelName,
      status: r.derivStatus ?? "No trade",
      // Direction words only with a recommendation: an unvalidated setup is study material.
      direction: recommended ? r.direction : null,
      role: r.role ?? "evaluate-only",
      validated: r.statisticallyValidated,
      recommended,
      reason: r.recommendation?.reason ?? "",
    };
  });
  const order = (s: DerivStrategyLine) => (s.recommended ? 0 : s.status === "Confirmed setup" ? 1 : s.status === "Monitoring" ? 2 : 3);
  strategies.sort((a, b) => order(a) - order(b));
  return {
    symbol: input.symbol,
    market: "deriv",
    name: input.name ?? null,
    family: input.family ?? null,
    price: input.price ?? null,
    decimals: input.decimals ?? null,
    asOf: input.asOf ?? null,
    stale: !!input.stale,
    openNow: input.openNow ?? null,
    htfBias: input.htfBias ?? null,
    counts: {
      confirmed: strategies.filter((s) => s.status === "Confirmed setup").length,
      monitoring: strategies.filter((s) => s.status === "Monitoring").length,
      recommended: strategies.filter((s) => s.recommended).length,
      validatedStrategies: strategies.filter((s) => s.validated).length,
    },
    strategies,
    spikes: input.family && SPIKE_FAMILIES.has(input.family) && input.bars1m?.length ? spikeSummary(input.bars1m.slice(-300)) : null,
    missing: input.missing ?? [],
    error: input.ok ? null : (input.error ?? "Could not be evaluated."),
  };
}

/** One headline per market, in plain words. Never a promise, never a forecast. */
export function headline(forex: ForexWatchItem[], deriv: DerivWatchItem[]): { forex: string; deriv: string } {
  const fConfirmed = forex.reduce((n, f) => n + f.counts.confirmed, 0);
  const fDeveloping = forex.reduce((n, f) => n + f.counts.developing, 0);
  const dRecommended = deriv.reduce((n, d) => n + d.counts.recommended, 0);
  const dConfirmed = deriv.reduce((n, d) => n + d.counts.confirmed, 0);
  const dMonitoring = deriv.reduce((n, d) => n + d.counts.monitoring, 0);
  const plural = (n: number, w: string) => `${n} ${n === 1 ? w : w.endsWith("y") ? `${w.slice(0, -1)}ies` : `${w}s`}`;
  return {
    forex: !forex.length
      ? "No Forex pairs on your dashboard."
      : fConfirmed
        ? `${plural(fConfirmed, "confirmed setup")} on your Forex pairs. Check each one before acting.`
        : fDeveloping
          ? `${plural(fDeveloping, "setup")} developing on your Forex pairs; none confirmed yet.`
          : "NO TRADE — The required ICT conditions have not been confirmed.",
    deriv: !deriv.length
      ? "No synthetic indices on your dashboard."
      : dRecommended
        ? `${plural(dRecommended, "recommended setup")} (confirmed, and the strategy is validated on that index).`
        : dConfirmed
          ? `${plural(dConfirmed, "confirmed setup")}, but no strategy is validated on those indices: study only.`
          : dMonitoring
            ? `Monitoring ${plural(dMonitoring, "strategy")} on your synthetic indices; nothing confirmed.`
            : "NO TRADE — The required ICT conditions have not been confirmed.",
  };
}
