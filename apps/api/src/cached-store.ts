import type { Store, StoredTrade } from "./db";

/**
 * Write-through read cache in front of the database. The API runs as a single
 * instance, so every write passes through here and the cache never goes
 * stale. Background work (alert checks, risk gates, calendar) then reads from
 * memory, which lets a free serverless Postgres scale to zero between visits.
 */
export function createCachedStore(inner: Store): Store {
  const settings = new Map<string, unknown>();
  const sourceCache = new Map<string, { value: string; fetchedAt: number } | null>();
  const profiles = new Map<string, Awaited<ReturnType<Store["getRiskProfile"]>>>();
  const trades = new Map<string, StoredTrade[]>();
  const manual = new Map<string, Awaited<ReturnType<Store["listManualEvents"]>>>();
  const validations = new Map<string, Awaited<ReturnType<Store["listValidations"]>>>();
  const instruments = new Map<string, Awaited<ReturnType<Store["listInstruments"]>>>();
  const notes = new Map<string, { list: Map<number, Awaited<ReturnType<Store["listNotifications"]>>>; unread: number | null }>();

  const noteCache = (actor: string) => {
    let n = notes.get(actor);
    if (!n) notes.set(actor, (n = { list: new Map(), unread: null }));
    return n;
  };
  const clone = <T>(v: T): T => (v === null || v === undefined ? v : structuredClone(v));

  return {
    ...inner,

    async getSetting(actor, key) {
      const k = `${actor}|${key}`;
      if (!settings.has(k)) settings.set(k, await inner.getSetting(actor, key));
      return clone(settings.get(k) ?? null);
    },
    async saveSetting(actor, key, value) {
      await inner.saveSetting(actor, key, value);
      settings.set(`${actor}|${key}`, clone(value));
    },

    async getCache(key) {
      if (!sourceCache.has(key)) sourceCache.set(key, await inner.getCache(key));
      return clone(sourceCache.get(key) ?? null);
    },
    async saveCache(key, value, fetchedAt) {
      await inner.saveCache(key, value, fetchedAt);
      sourceCache.set(key, { value, fetchedAt });
    },

    async getRiskProfile(actor) {
      if (!profiles.has(actor)) profiles.set(actor, await inner.getRiskProfile(actor));
      return clone(profiles.get(actor) ?? null);
    },
    async saveRiskProfile(actor, p) {
      await inner.saveRiskProfile(actor, p);
      profiles.delete(actor);
    },

    async listTrades(actor, since) {
      if (!trades.has(actor)) trades.set(actor, await inner.listTrades(actor, 0));
      return clone(trades.get(actor)!.filter((t) => t.openedAt >= since || t.closedAt === null));
    },
    async addTrade(t) {
      const r = await inner.addTrade(t);
      trades.delete(t.actor);
      return r;
    },
    async closeTrade(actor, id, exit, pnl, closedAt) {
      const r = await inner.closeTrade(actor, id, exit, pnl, closedAt);
      trades.delete(actor);
      return r;
    },
    async updateJournal(actor, tradeId, patch) {
      const r = await inner.updateJournal(actor, tradeId, patch);
      if (Object.keys(patch).length) trades.delete(actor);
      return r;
    },

    async listManualEvents(actor) {
      if (!manual.has(actor)) manual.set(actor, await inner.listManualEvents(actor));
      return clone(manual.get(actor)!);
    },
    async addManualEvent(e) {
      const r = await inner.addManualEvent(e);
      manual.delete(e.actor);
      return r;
    },
    async updateManualEvent(actor, id, patch) {
      const r = await inner.updateManualEvent(actor, id, patch);
      manual.delete(actor);
      return r;
    },
    async deleteManualEvent(actor, id) {
      const r = await inner.deleteManualEvent(actor, id);
      manual.delete(actor);
      return r;
    },

    async listValidations(actor, apiSymbol) {
      if (!validations.has(actor)) validations.set(actor, await inner.listValidations(actor));
      return clone(validations.get(actor)!.filter((v) => !apiSymbol || v.apiSymbol === apiSymbol));
    },
    async saveValidation(v) {
      await inner.saveValidation(v);
      validations.delete(v.actor);
    },
    async deleteBacktest(actor, id) {
      const r = await inner.deleteBacktest(actor, id);
      validations.delete(actor);
      return r;
    },

    async listInstruments(market) {
      const k = market ?? "*";
      if (!instruments.has(k)) instruments.set(k, await inner.listInstruments(market));
      return clone(instruments.get(k)!);
    },
    async upsertInstruments(list) {
      await inner.upsertInstruments(list);
      instruments.clear();
    },

    async listNotifications(actor, limit) {
      const n = noteCache(actor);
      if (!n.list.has(limit)) n.list.set(limit, await inner.listNotifications(actor, limit));
      return clone(n.list.get(limit)!);
    },
    async unreadNotifications(actor) {
      const n = noteCache(actor);
      if (n.unread === null) n.unread = await inner.unreadNotifications(actor);
      return n.unread;
    },
    async addNotification(x) {
      const r = await inner.addNotification(x);
      if (r) notes.delete(x.actor);
      return r;
    },
    async markNotificationsRead(actor, ids, at) {
      await inner.markNotificationsRead(actor, ids, at);
      notes.delete(actor);
    },
  };
}
