import type { Analysis, Bar } from "@ict/ict-engine";
import type { ModelResult } from "@ict/ict-models";
import type { Impact } from "@ict/calendar";
import { forexSymbolFromApi } from "@ict/market-data";
import { FOREX_INSTRUMENTS } from "@ict/core";
import type { Store, StoredNotification } from "../db";
import type { CalendarService } from "../calendar-service";
import type { AlertChannel } from "./channels";
import { ALERT_KINDS, detectAnalysisAlerts, detectNewsAlerts, detectSetupAlerts, type AlertCandidate, type AlertKind } from "./detect";

export interface AlertSettings {
  enabled: boolean;
  /** Provider symbols (frxEURUSD, R_75…). */
  watchlist: string[];
  timeframe: "5M" | "15M" | "1H";
  kinds: Record<AlertKind, boolean>;
  /** Model ids to alert on; empty = all. */
  models: string[];
  approachAtr: number;
  newsLeadMinutes: number;
  newsMinImpact: Impact;
  /** Extra channels to deliver to (in-app is always on). */
  channels: string[];
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  enabled: false,
  watchlist: ["frxEURUSD"],
  timeframe: "15M",
  kinds: Object.fromEntries(ALERT_KINDS.map((k) => [k, true])) as Record<AlertKind, boolean>,
  models: [],
  approachAtr: 0.5,
  newsLeadMinutes: 30,
  newsMinImpact: "high",
  channels: [],
};

export const MAX_WATCHLIST = 5;

export function validateAlertSettings(input: Record<string, unknown>, current: AlertSettings, knownModels: string[]): { ok: true; settings: AlertSettings } | { ok: false; error: string } {
  const s: AlertSettings = structuredClone(current);
  const errors: string[] = [];
  if (input.enabled !== undefined) s.enabled = input.enabled === true;
  if (input.watchlist !== undefined) {
    const list = Array.isArray(input.watchlist) ? [...new Set(input.watchlist.map(String))] : [];
    if (list.length > MAX_WATCHLIST) errors.push(`Watch at most ${MAX_WATCHLIST} instruments.`);
    else if (list.some((x) => !/^\w{2,30}$/.test(x))) errors.push("watchlist contains an invalid symbol.");
    else s.watchlist = list;
  }
  if (input.timeframe !== undefined) {
    if (!["5M", "15M", "1H"].includes(String(input.timeframe))) errors.push("timeframe must be 5M, 15M or 1H.");
    else s.timeframe = input.timeframe as AlertSettings["timeframe"];
  }
  if (input.kinds !== undefined && typeof input.kinds === "object" && input.kinds) {
    for (const k of ALERT_KINDS) {
      const v = (input.kinds as Record<string, unknown>)[k];
      if (v !== undefined) s.kinds[k] = v === true;
    }
  }
  if (input.models !== undefined) {
    const m = Array.isArray(input.models) ? input.models.map(String) : [];
    if (m.some((x) => !knownModels.includes(x))) errors.push("models contains an unknown model.");
    else s.models = m;
  }
  const num = (k: "approachAtr" | "newsLeadMinutes", min: number, max: number) => {
    if (input[k] === undefined) return;
    const v = Number(input[k]);
    if (!Number.isFinite(v) || v < min || v > max) errors.push(`${k} must be between ${min} and ${max}.`);
    else s[k] = v;
  };
  num("approachAtr", 0.1, 3);
  num("newsLeadMinutes", 5, 240);
  if (input.newsMinImpact !== undefined) {
    if (input.newsMinImpact !== "high" && input.newsMinImpact !== "medium") errors.push("newsMinImpact must be high or medium.");
    else s.newsMinImpact = input.newsMinImpact;
  }
  if (input.channels !== undefined) s.channels = Array.isArray(input.channels) ? input.channels.map(String).filter((c) => c !== "in-app") : [];
  return errors.length ? { ok: false, error: errors.join(" ") } : { ok: true, settings: s };
}

/** What the watcher needs from the analysis pipeline for one symbol. */
export interface SymbolSnapshot {
  stale: boolean;
  analyses: Analysis[];
  bars: Record<string, Bar[]>;
  results: ModelResult[];
}

export interface AlertServiceDeps {
  store: Store;
  calendar: CalendarService;
  channels: AlertChannel[];
  /** The single user (admin) whose watchlist is checked. */
  actor: () => string | null;
  load: (symbol: string, market: "forex" | "deriv", actor: string) => Promise<SymbolSnapshot | null>;
  decimalsFor: (symbol: string) => Promise<number>;
  now?: () => number;
  intervalMs?: number;
}

interface SymbolState {
  watermark: number;
  statuses: Map<string, string>;
}

export interface WatchRun {
  at: number;
  checked: string[];
  skipped: Array<{ symbol: string; reason: string }>;
  created: number;
  channelErrors: string[];
}

export function createAlertService(deps: AlertServiceDeps) {
  const now = deps.now ?? (() => Date.now());
  const nowS = () => Math.floor(now() / 1000);
  const state = new Map<string, SymbolState>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<WatchRun | null> | null = null;
  let lastRun: WatchRun | null = null;

  async function getSettings(actor: string): Promise<AlertSettings> {
    const saved = (await deps.store.getSetting(actor, "alerts")) as Partial<AlertSettings> | null;
    return { ...DEFAULT_ALERT_SETTINGS, ...saved, kinds: { ...DEFAULT_ALERT_SETTINGS.kinds, ...(saved?.kinds ?? {}) } };
  }

  async function emit(actor: string, c: AlertCandidate, settings: AlertSettings, run: WatchRun) {
    const stored = await deps.store.addNotification({ actor, dedupeKey: c.dedupeKey, kind: c.kind, severity: c.severity, title: c.title, body: c.body, symbol: c.symbol, data: c.data, createdAt: nowS() });
    if (!stored) return;
    run.created++;
    for (const ch of deps.channels) {
      if (ch.id === "in-app" || !ch.configured || !settings.channels.includes(ch.id)) continue;
      await ch.send(stored as StoredNotification).catch((e) => run.channelErrors.push(`${ch.name}: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  /** One pass over the watchlist. The first pass for a symbol only records a baseline. */
  async function runOnce(): Promise<WatchRun | null> {
    const actor = deps.actor();
    if (!actor) return null;
    const settings = await getSettings(actor);
    const run: WatchRun = { at: nowS(), checked: [], skipped: [], created: 0, channelErrors: [] };
    if (!settings.enabled) {
      lastRun = run;
      return run;
    }
    const kinds = new Set(ALERT_KINDS.filter((k) => settings.kinds[k]));

    for (const symbol of settings.watchlist) {
      const market = symbol.startsWith("frx") ? "forex" : "deriv";
      let snap: SymbolSnapshot | null;
      try {
        snap = await deps.load(symbol, market, actor);
      } catch (e) {
        run.skipped.push({ symbol, reason: e instanceof Error ? e.message : String(e) });
        continue;
      }
      if (!snap) {
        run.skipped.push({ symbol, reason: "Market data unavailable." });
        continue;
      }
      if (snap.stale) {
        // Never alert from stored bars while the feed is down.
        run.skipped.push({ symbol, reason: "Feed down: stored bars only, no alerts." });
        continue;
      }
      const analysis = snap.analyses.find((a) => a.timeframe === settings.timeframe);
      const bars = snap.bars[settings.timeframe];
      const key = `${actor}|${symbol}|${settings.timeframe}`;
      const prev = state.get(key);
      const label = forexSymbolFromApi(symbol) ?? symbol;
      const decimals = await deps.decimalsFor(symbol);
      if (prev && analysis && bars) {
        for (const c of detectAnalysisAlerts({ symbol, label, analysis, bars, since: prev.watermark, kinds, approachAtr: settings.approachAtr, decimals })) await emit(actor, c, settings, run);
        for (const c of detectSetupAlerts({ symbol, label, market, results: snap.results, previous: prev.statuses, kinds, models: settings.models, decimals })) await emit(actor, c, settings, run);
      }
      state.set(key, { watermark: analysis?.asOf ?? prev?.watermark ?? 0, statuses: new Map(snap.results.map((r) => [r.modelId, r.status])) });
      run.checked.push(symbol);
    }

    if (kinds.has("news")) {
      const ccys = [...new Set(settings.watchlist.flatMap((s) => {
        const fx = forexSymbolFromApi(s);
        const spec = fx ? FOREX_INSTRUMENTS.find((i) => i.symbol === fx) : undefined;
        return spec ? [spec.base, spec.quote] : [];
      }))];
      if (ccys.length) {
        try {
          const { events } = await deps.calendar.all(actor);
          for (const c of detectNewsAlerts({ events, currencies: ccys, now: nowS(), leadMinutes: settings.newsLeadMinutes, minImpact: settings.newsMinImpact })) await emit(actor, c, settings, run);
        } catch (e) {
          run.skipped.push({ symbol: "calendar", reason: e instanceof Error ? e.message : String(e) });
        }
      }
    }
    lastRun = run;
    return run;
  }

  function tick() {
    if (running) return running;
    running = runOnce().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    getSettings,
    tick,
    status: () => ({ running: timer !== null, intervalMs: deps.intervalMs ?? 120_000, lastRun }),
    start() {
      if (timer) return;
      timer = setInterval(() => void tick().catch(() => undefined), deps.intervalMs ?? 120_000);
      void tick().catch(() => undefined);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type AlertService = ReturnType<typeof createAlertService>;
