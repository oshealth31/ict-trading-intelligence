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

  it("marks instruments missing from a later discovery as unlisted and keeps first-seen time", async () => {
    const [before] = (await store.listInstruments("deriv")).filter((i) => i.apiSymbol === "R_75");
    expect(before!.listed).toBe(true);
    expect(before!.firstSeenAt).toMatch(/^\d{4}-/);
    await store.upsertInstruments([
      { apiSymbol: "frxEURUSD", name: "EUR/USD", market: "forex", forexSymbol: "EUR/USD", family: null, decimals: 5, isOpen: true, isSuspended: false, rawMarket: "forex", rawSubmarket: "major_pairs" },
    ]);
    const r75 = (await store.listInstruments("deriv")).find((i) => i.apiSymbol === "R_75")!;
    expect(r75.listed).toBe(false);
    expect(r75.firstSeenAt).toBe(before!.firstSeenAt);
    await store.upsertInstruments([{ ...r75, listed: undefined }]);
    expect((await store.listInstruments("deriv")).find((i) => i.apiSymbol === "R_75")!.listed).toBe(true);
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

  it("stores a synthetic trade's multiplier contract", async () => {
    const contract = { type: "MULTDOWN" as const, multiplier: 200, stake: 25.5, commission: 0.46, worstCase: 25.5 };
    const t = await store.addTrade({ actor: "s@x", apiSymbol: "BOOM1000", symbol: "BOOM1000", market: "deriv", direction: "short", lots: 25.5, entry: 15747.089, stop: 15790, target: 15600, riskAmount: 14.3, modelId: "post-spike", notes: "", openedAt: 1_800_000_000, contract });
    expect(t.contract).toEqual(contract);
    expect((await store.listTrades("s@x", 0))[0]!.contract).toEqual(contract);
    const fx = (await store.listTrades("a@x", 0))[0]!;
    expect(fx.contract).toBeNull();
  });

  it("stores AI exchanges", async () => {
    await expect(store.saveAiMessage({ actor: "a@x", kind: "ask", symbol: "R_75", question: "q", answer: "a", source: "engine-summary", model: null, noTrade: true, warnings: [], citedFacts: [] })).resolves.toBeUndefined();
  });

  it("writes audit entries", async () => {
    await expect(store.audit("admin", "login", { ok: true })).resolves.toBeUndefined();
  });

  it("stores settings, the source cache and your own calendar events", async () => {
    await store.saveSetting("a@x", "blackout", { high: { minutesBefore: 30, minutesAfter: 30 } });
    await store.saveSetting("a@x", "blackout", { high: null });
    expect(await store.getSetting("a@x", "blackout")).toEqual({ high: null });
    expect(await store.getSetting("a@x", "missing")).toBeNull();
    await store.saveCache("feed:bls", "BEGIN:VCALENDAR", 1_800_000_000);
    expect(await store.getCache("feed:bls")).toEqual({ value: "BEGIN:VCALENDAR", fetchedAt: 1_800_000_000 });
    const e = await store.addManualEvent({ actor: "a@x", title: "Speech", currency: "USD", impact: "high", time: 1_800_000_000, previous: null, forecast: null, actual: null, sourceUrl: null, note: "" });
    expect((await store.updateManualEvent("a@x", e.id, { actual: "done" }))!.actual).toBe("done");
    expect(await store.updateManualEvent("other", e.id, { actual: "x" })).toBeNull();
    expect(await store.listManualEvents("a@x")).toHaveLength(1);
    expect(await store.deleteManualEvent("a@x", e.id)).toBe(true);
  });

  it("stores notifications once per dedupe key and tracks read state", async () => {
    const n = { actor: "a@x", dedupeKey: "mss:1", kind: "mss", severity: "important" as const, title: "MSS", body: "b", symbol: "R_75", data: { x: 1 }, createdAt: 1_800_000_000 };
    const first = await store.addNotification(n);
    expect(first).toMatchObject({ title: "MSS", readAt: null, data: { x: 1 } });
    expect(await store.addNotification(n)).toBeNull();
    await store.addNotification({ ...n, dedupeKey: "mss:2", createdAt: 1_800_000_100 });
    expect((await store.listNotifications("a@x", 10)).map((x) => x.createdAt)).toEqual([1_800_000_100, 1_800_000_000]);
    await store.markNotificationsRead("a@x", [first!.id], 1_800_000_200);
    expect(await store.unreadNotifications("a@x")).toBe(1);
    await store.markNotificationsRead("a@x", "all", 1_800_000_300);
    expect(await store.unreadNotifications("a@x")).toBe(0);
  });

  it("stores journal fields and screenshots on trades", async () => {
    const t = await store.addTrade({ actor: "j@x", apiSymbol: "frxEURUSD", symbol: "EUR/USD", market: "forex", direction: "long", lots: 1, entry: 1.1, stop: 1.09, target: null, riskAmount: 100, modelId: null, notes: "", openedAt: 1_800_000_000 });
    const j = await store.updateJournal("j@x", t.id, { planFollowed: true, mistakes: ["Chased price"], rating: 4, lessons: "ok", notes: "n" });
    expect(j!.journal).toMatchObject({ planFollowed: true, mistakes: ["Chased price"], rating: 4, lessons: "ok", notes: "n" });
    expect(await store.updateJournal("other", t.id, { rating: 1 })).toBeNull();
    const shot = await store.addScreenshot("j@x", t.id, "image/png", Buffer.from([1, 2, 3]), "c");
    expect(shot).toMatchObject({ bytes: 3, caption: "c" });
    expect(await store.addScreenshot("other", t.id, "image/png", Buffer.from([1]), "")).toBeNull();
    expect((await store.getScreenshot("j@x", shot!.id))!.data).toEqual(Buffer.from([1, 2, 3]));
    const list = await store.listJournal("j@x", 0, 1_900_000_000);
    expect(list[0]!.screenshots).toHaveLength(1);
    expect(await store.deleteScreenshot("j@x", shot!.id)).toBe(true);
  });

  it("stores backtest runs and validations, removing validations with their run", async () => {
    const r = await store.createBacktest({ actor: "b@x", apiSymbol: "R_75", market: "deriv", params: { bars: 500 } });
    expect(r.status).toBe("queued");
    await store.updateBacktest(r.id, { status: "done", progress: 1, periodFrom: 1_800_000_000, periodTo: 1_800_100_000, report: { overall: { trades: 3 } }, trades: [{ id: "t" }], notes: ["n"], finishedAt: 1_800_100_100 });
    const got = await store.getBacktest("b@x", r.id);
    expect(got).toMatchObject({ status: "done", progress: 1, periodFrom: 1_800_000_000, report: { overall: { trades: 3 } }, trades: [{ id: "t" }], notes: ["n"] });
    expect((await store.listBacktests("b@x", 10))[0]!.trades).toBeNull();
    await store.updateBacktest(r.id, { bars: [[1, 2, 3, 1, 2]], decimals: 4 });
    expect(await store.getBacktestBars("b@x", r.id)).toEqual({ bars: [[1, 2, 3, 1, 2]], decimals: 4 });
    expect(await store.getBacktestBars("other", r.id)).toBeNull();
    expect(await store.saveDrawings("b@x", r.id, [{ id: "a" }])).toBe(true);
    expect((await store.getBacktest("b@x", r.id))!.drawings).toEqual([{ id: "a" }]);
    await store.saveValidation({ actor: "b@x", apiSymbol: "R_75", modelId: "ote", verdict: "insufficient", detail: { trades: 3 }, runId: r.id, updatedAt: 1_800_100_100 });
    await store.saveValidation({ actor: "b@x", apiSymbol: "R_75", modelId: "ote", verdict: "negative", detail: { trades: 40 }, runId: r.id, updatedAt: 1_800_100_200 });
    expect((await store.listValidations("b@x", "R_75")).map((v) => v.verdict)).toEqual(["negative"]);
    expect(await store.deleteBacktest("b@x", r.id)).toBe(true);
    expect(await store.listValidations("b@x")).toHaveLength(0);
  });
});

describe("database connection retries", () => {
  it("retries only when the database could not be reached", async () => {
    const { isConnectError, withConnectRetry } = await import("./db");
    const agg = Object.assign(new Error(""), { name: "AggregateError", code: "ETIMEDOUT" });
    expect(isConnectError(agg)).toBe(true);
    expect(isConnectError(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(true);
    expect(isConnectError(new Error("duplicate key value violates unique constraint"))).toBe(false);
    let calls = 0;
    const flaky = async () => {
      calls++;
      if (calls < 3) throw agg;
      return "ok";
    };
    expect(await withConnectRetry(flaky, [1, 1, 1])).toBe("ok");
    expect(calls).toBe(3);
    let n = 0;
    await expect(
      withConnectRetry(async () => {
        n++;
        throw new Error("syntax error");
      }, [1, 1]),
    ).rejects.toThrow("syntax error");
    expect(n).toBe(1);
    await expect(withConnectRetry(async () => { throw agg; }, [1])).rejects.toBe(agg);
  });
});
