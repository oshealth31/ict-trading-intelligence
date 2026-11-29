import type { Candle, DiscoveredInstrument, SeriesKind } from "@ict/market-data";
import type { AiMessage, Store, StoredTrade } from "./db";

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
    async close() {},
  };
}
