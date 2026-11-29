import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createPgStore, type Store } from "./db";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Postgres store", () => {
  let store: Store;

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await admin.end();
    store = createPgStore(url!);
    await store.migrate();
  });
  afterAll(async () => store?.close());

  it("applies migrations once", async () => {
    expect(await store.migrate()).toEqual([]);
  });

  it("stores only complete candles and reads them back in order", async () => {
    const n = await store.upsertCandles("R_75", "1M", "historical", "deriv", [
      { time: 120, open: 2, high: 3, low: 1, close: 2.5, complete: true },
      { time: 60, open: 1, high: 2, low: 0.5, close: 1.5, complete: true },
      { time: 180, open: 2.5, high: 2.6, low: 2.4, close: 2.5, complete: false },
    ]);
    expect(n).toBe(2);
    const r = await store.getCandles("R_75", "1M", 10);
    expect(r.candles.map((c) => c.time)).toEqual([60, 120]);
    expect(r.candles[1]).toMatchObject({ open: 2, high: 3, low: 1, close: 2.5, complete: true });
    expect(r.kind).toBe("historical");
  });

  it("updates on conflict instead of duplicating", async () => {
    await store.upsertCandles("R_75", "1M", "historical", "deriv", [{ time: 60, open: 1, high: 2.2, low: 0.5, close: 1.6, complete: true }]);
    const r = await store.getCandles("R_75", "1M", 10);
    expect(r.candles).toHaveLength(2);
    expect(r.candles[0]!.close).toBe(1.6);
  });

  it("rejects impossible bars at the database level", async () => {
    await expect(store.upsertCandles("R_75", "5M", "historical", "deriv", [{ time: 300, open: 2, high: 1, low: 0.5, close: 1.5, complete: true }])).rejects.toThrow();
  });

  it("upserts and lists instruments by market", async () => {
    await store.upsertInstruments([
      { apiSymbol: "R_75", name: "Volatility 75 Index", market: "deriv", forexSymbol: null, family: "volatility", decimals: 4, isOpen: true, isSuspended: false, rawMarket: "synthetic_index", rawSubmarket: "random_index" },
      { apiSymbol: "frxEURUSD", name: "EUR/USD", market: "forex", forexSymbol: "EUR/USD", family: null, decimals: 5, isOpen: true, isSuspended: false, rawMarket: "forex", rawSubmarket: "major_pairs" },
    ]);
    expect((await store.listInstruments("deriv")).map((i) => i.apiSymbol)).toEqual(["R_75"]);
    expect(await store.listInstruments()).toHaveLength(2);
  });

  it("stores the risk profile and the trade log", async () => {
    await store.saveRiskProfile("a@x", { balance: 5000, riskPct: 1 });
    expect(await store.getRiskProfile("a@x")).toEqual({ balance: 5000, riskPct: 1 });
    const t = await store.addTrade({ actor: "a@x", apiSymbol: "frxEURUSD", symbol: "EUR/USD", market: "forex", direction: "long", lots: 0.5, entry: 1.085, stop: 1.083, target: null, riskAmount: 100, modelId: "sweep-mss", notes: "", openedAt: 1_800_000_000 });
    expect(t).toMatchObject({ lots: 0.5, entry: 1.085, closedAt: null });
    const closed = await store.closeTrade("a@x", t.id, 1.089, 200, 1_800_003_600);
    expect(closed).toMatchObject({ exit: 1.089, pnl: 200, closedAt: 1_800_003_600 });
    expect(await store.closeTrade("a@x", t.id, 1.09, 1, 1)).toBeNull();
    expect(await store.listTrades("a@x", 0)).toHaveLength(1);
    expect(await store.listTrades("someone-else", 0)).toHaveLength(0);
  });

  it("stores AI exchanges", async () => {
    await expect(store.saveAiMessage({ actor: "a@x", kind: "ask", symbol: "R_75", question: "q", answer: "a", source: "engine-summary", model: null, noTrade: true, warnings: [], citedFacts: [] })).resolves.toBeUndefined();
  });

  it("writes audit entries", async () => {
    await expect(store.audit("admin", "login", { ok: true })).resolves.toBeUndefined();
  });
});
