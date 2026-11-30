import type { Candle, DiscoveredInstrument, SeriesKind } from "@ict/market-data";
import type { AiMessage, BacktestRun, JournalEntry, JournalTrade, ManualEvent, ModelValidation, ScreenshotMeta, Store, StoredNotification, StoredTrade } from "./db";

/**
 * In-memory Store with the same rules as the Postgres store (complete bars
 * only, upsert by time). Used in tests and when no DATABASE_URL is set;
 * nothing survives a restart.
 */
export function createMemoryStore(): Store {
  const instruments = new Map<string, DiscoveredInstrument>();
  const candles = new Map<string, { kind: SeriesKind; rows: Map<number, Candle>; ingestedAt: Date }>();
  const audit: Array<{ actor: string; action: string; detail: Record<string, unknown> }> = [];
  const aiMessages: AiMessage[] = [];
  const profiles = new Map<string, Record<string, unknown>>();
  const trades: StoredTrade[] = [];
  let tradeId = 0;
  const settings = new Map<string, unknown>();
  const cache = new Map<string, { value: string; fetchedAt: number }>();
  const events: ManualEvent[] = [];
  let eventId = 0;
  const notes: Array<StoredNotification & { dedupeKey: string }> = [];
  let noteId = 0;
  const journal = new Map<string, JournalEntry>();
  const shots: Array<ScreenshotMeta & { actor: string; data: Buffer }> = [];
  let shotId = 0;
  const runs: BacktestRun[] = [];
  const creds = new Map<string, { passwordHash: string; sessionVersion: number }>();
  const runBars = new Map<string, { bars: number[][]; decimals: number | null }>();
  let runId = 0;
  const validations = new Map<string, ModelValidation>();
  const emptyJournal = (notes: string): JournalEntry => ({ planFollowed: null, emotionBefore: null, emotionAfter: null, mistakes: [], lessons: "", rating: null, tags: [], notes });
  const withJournal = (t: StoredTrade): JournalTrade => ({
    ...t,
    journal: { ...(journal.get(t.id) ?? emptyJournal(t.notes)), notes: journal.get(t.id)?.notes ?? t.notes },
    screenshots: shots.filter((x) => x.tradeId === t.id).map(({ actor: _a, data: _d, ...m }) => m),
  });

  return {
    async migrate() {
      return [];
    },
    async upsertInstruments(list) {
      if (!list.length) return;
      const nowIso = new Date().toISOString();
      const keep = new Set(list.map((i) => i.apiSymbol));
      for (const [k, v] of instruments) if (!keep.has(k)) instruments.set(k, { ...v, listed: false });
      for (const i of list) instruments.set(i.apiSymbol, { ...i, listed: true, firstSeenAt: instruments.get(i.apiSymbol)?.firstSeenAt ?? nowIso });
    },
    async listInstruments(market) {
      return [...instruments.values()].filter((i) => !market || i.market === market).sort((a, b) => a.market.localeCompare(b.market) || a.name.localeCompare(b.name));
    },
    async upsertCandles(symbol, timeframe, kind, _provider, list) {
      const key = `${symbol}|${timeframe}`;
      const entry = candles.get(key) ?? { kind, rows: new Map<number, Candle>(), ingestedAt: new Date() };
      let n = 0;
      for (const c of list) {
        if (!c.complete) continue;
        if (c.high < Math.max(c.open, c.close) || c.low > Math.min(c.open, c.close)) throw new Error("Impossible bar");
        entry.rows.set(c.time, { ...c });
        n++;
      }
      entry.kind = kind;
      entry.ingestedAt = new Date();
      candles.set(key, entry);
      return n;
    },
    async getCandles(symbol, timeframe, limit) {
      const e = candles.get(`${symbol}|${timeframe}`);
      if (!e) return { candles: [], kind: null, lastIngestedAt: null };
      const rows = [...e.rows.values()].sort((a, b) => a.time - b.time).slice(-limit);
      return { candles: rows, kind: e.kind, lastIngestedAt: e.ingestedAt };
    },
    async audit(actor, action, detail = {}) {
      audit.push({ actor, action, detail });
    },
    async saveAiMessage(m) {
      aiMessages.push(m);
    },
    async getRiskProfile(actor) {
      return profiles.get(actor) ?? null;
    },
    async saveRiskProfile(actor, p) {
      profiles.set(actor, p);
    },
    async listTrades(actor, since) {
      return trades.filter((t) => t.actor === actor && (t.openedAt >= since || t.closedAt === null)).sort((a, b) => b.openedAt - a.openedAt);
    },
    async addTrade(t) {
      const row: StoredTrade = { ...t, contract: t.contract ?? null, id: String(++tradeId), exit: null, pnl: null, closedAt: null };
      trades.push(row);
      return row;
    },
    async closeTrade(actor, id, exit, pnl, closedAt) {
      const t = trades.find((x) => x.actor === actor && x.id === id && x.closedAt === null);
      if (!t) return null;
      Object.assign(t, { exit, pnl, closedAt });
      return t;
    },
    async getSetting(actor, key) {
      const v = settings.get(`${actor}|${key}`);
      return v === undefined ? null : structuredClone(v);
    },
    async saveSetting(actor, key, value) {
      settings.set(`${actor}|${key}`, structuredClone(value));
    },
    async getCache(key) {
      return cache.get(key) ?? null;
    },
    async saveCache(key, value, fetchedAt) {
      cache.set(key, { value, fetchedAt });
    },
    async listManualEvents(actor) {
      return events.filter((e) => e.actor === actor).sort((a, b) => a.time - b.time).map((e) => ({ ...e }));
    },
    async addManualEvent(e) {
      const row = { ...e, id: String(++eventId) };
      events.push(row);
      return { ...row };
    },
    async updateManualEvent(actor, id, patch) {
      const e = events.find((x) => x.actor === actor && x.id === id);
      if (!e) return null;
      for (const k of ["previous", "forecast", "actual", "note"] as const) if (patch[k] !== undefined) (e as unknown as Record<string, unknown>)[k] = patch[k];
      return { ...e };
    },
    async deleteManualEvent(actor, id) {
      const i = events.findIndex((x) => x.actor === actor && x.id === id);
      if (i < 0) return false;
      events.splice(i, 1);
      return true;
    },
    async addNotification(n) {
      if (notes.some((x) => x.actor === n.actor && x.dedupeKey === n.dedupeKey)) return null;
      const row = { ...n, id: String(++noteId), readAt: null };
      notes.push(row);
      const { dedupeKey: _d, ...out } = row;
      return out;
    },
    async listNotifications(actor, limit) {
      return notes
        .filter((x) => x.actor === actor)
        .sort((a, b) => b.createdAt - a.createdAt || Number(b.id) - Number(a.id))
        .slice(0, limit)
        .map(({ dedupeKey: _d, ...x }) => ({ ...x }));
    },
    async unreadNotifications(actor) {
      return notes.filter((x) => x.actor === actor && x.readAt === null).length;
    },
    async markNotificationsRead(actor, ids, at) {
      for (const x of notes) if (x.actor === actor && x.readAt === null && (ids === "all" || ids.includes(x.id))) x.readAt = at;
    },
    async listJournal(actor, since, until) {
      return trades.filter((t) => t.actor === actor && t.openedAt >= since && t.openedAt <= until).sort((a, b) => b.openedAt - a.openedAt).map(withJournal);
    },
    async updateJournal(actor, tradeId, patch) {
      const t = trades.find((x) => x.actor === actor && x.id === tradeId);
      if (!t) return null;
      const cur = journal.get(tradeId) ?? emptyJournal(t.notes);
      const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as JournalEntry;
      journal.set(tradeId, next);
      if (patch.notes !== undefined) t.notes = patch.notes;
      return withJournal(t);
    },
    async addScreenshot(actor, tradeId, mediaType, data, caption) {
      if (!trades.some((x) => x.actor === actor && x.id === tradeId)) return null;
      const row = { id: String(++shotId), tradeId, mediaType, bytes: data.length, caption, createdAt: Math.floor(Date.now() / 1000), actor, data };
      shots.push(row);
      const { actor: _a, data: _d, ...meta } = row;
      return meta;
    },
    async getScreenshot(actor, id) {
      const x = shots.find((s) => s.actor === actor && s.id === id);
      return x ? { mediaType: x.mediaType, data: x.data } : null;
    },
    async deleteScreenshot(actor, id) {
      const i = shots.findIndex((s) => s.actor === actor && s.id === id);
      if (i < 0) return false;
      shots.splice(i, 1);
      return true;
    },
    async createBacktest(b) {
      const r: BacktestRun = { id: String(++runId), actor: b.actor, apiSymbol: b.apiSymbol, market: b.market, params: structuredClone(b.params), status: "queued", progress: 0, error: null, periodFrom: null, periodTo: null, report: null, trades: null, notes: [], drawings: [], createdAt: Math.floor(Date.now() / 1000), finishedAt: null };
      runs.push(r);
      return structuredClone(r);
    },
    async updateBacktest(id, patch) {
      const { bars, decimals, ...rest } = patch;
      if (bars !== undefined || decimals !== undefined) runBars.set(id, { bars: bars ?? runBars.get(id)?.bars ?? [], decimals: decimals ?? runBars.get(id)?.decimals ?? null });
      const r = runs.find((x) => x.id === id);
      if (r) Object.assign(r, structuredClone(Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined))));
    },
    async getBacktestBars(actor, id) {
      if (!runs.some((x) => x.actor === actor && x.id === id)) return null;
      return runBars.get(id) ?? { bars: [], decimals: null };
    },
    async saveDrawings(actor, id, drawings) {
      const r = runs.find((x) => x.actor === actor && x.id === id);
      if (!r) return false;
      r.drawings = structuredClone(drawings);
      return true;
    },
    async getBacktest(actor, id) {
      const r = runs.find((x) => x.actor === actor && x.id === id);
      return r ? structuredClone(r) : null;
    },
    async listBacktests(actor, limit) {
      return runs.filter((x) => x.actor === actor).sort((a, b) => Number(b.id) - Number(a.id)).slice(0, limit).map((r) => ({ ...structuredClone(r), trades: null }));
    },
    async deleteBacktest(actor, id) {
      const i = runs.findIndex((x) => x.actor === actor && x.id === id);
      if (i < 0) return false;
      runs.splice(i, 1);
      for (const [k, v] of validations) if (v.runId === id) validations.delete(k);
      return true;
    },
    async saveValidation(v) {
      validations.set(`${v.actor}|${v.apiSymbol}|${v.modelId}`, structuredClone(v));
    },
    async listValidations(actor, apiSymbol) {
      return [...validations.values()].filter((v) => v.actor === actor && (!apiSymbol || v.apiSymbol === apiSymbol)).map((v) => structuredClone(v));
    },
    async getCredentials(email) {
      return creds.get(email) ?? null;
    },
    async saveCredentials(email, passwordHash, sessionVersion) {
      creds.set(email, { passwordHash, sessionVersion });
    },
    async close() {},
  };
}
