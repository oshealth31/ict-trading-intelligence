import type { Candle, DiscoveredInstrument, SeriesKind } from "@ict/market-data";
import type { AiMessage, ManualEvent, Store, StoredNotification, StoredTrade } from "./db";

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

  return {
    async migrate() {
      return [];
    },
    async upsertInstruments(list) {
      for (const i of list) instruments.set(i.apiSymbol, i);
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
      const row: StoredTrade = { ...t, id: String(++tradeId), exit: null, pnl: null, closedAt: null };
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
    async close() {},
  };
}
