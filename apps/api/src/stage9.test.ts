import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { DerivClient } from "@ict/market-data";
import { startMockDeriv, type MockDeriv } from "@ict/market-data/testing";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";
import { validateJournal, journalStats } from "./journal";
import type { JournalTrade } from "./db";
import type { AuthConfig } from "./auth";

const PASSWORD = "correct horse battery staple";
const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;
// 1×1 PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("journal validation and statistics", () => {
  it("accepts presets and custom entries within limits", () => {
    const ok = validateJournal({ planFollowed: true, emotionBefore: "Calm", mistakes: ["Chased price", "Chased price", "My own"], rating: 4, lessons: "Wait for the MSS." });
    expect(ok.ok && ok.patch.mistakes).toEqual(["Chased price", "My own"]);
    expect(validateJournal({ rating: 9 }).ok).toBe(false);
    expect(validateJournal({ planFollowed: "yes" }).ok).toBe(false);
    expect(validateJournal({ mistakes: Array(13).fill("x") }).ok).toBe(false);
  });

  it("measures closed trades in R and breaks them down", () => {
    const t = (id: string, pnl: number | null, extra: Partial<JournalTrade["journal"]> = {}, modelId: string | null = "sweep-mss"): JournalTrade => ({
      id, actor: "a", apiSymbol: "frxEURUSD", symbol: "EUR/USD", market: "forex", direction: "long", lots: 1, entry: 1, stop: 0.99, target: null, exit: pnl === null ? null : 1, riskAmount: 100, pnl, modelId, notes: "",
      openedAt: Date.parse("2027-01-12T14:00:00Z") / 1000, closedAt: pnl === null ? null : Date.parse("2027-01-12T15:00:00Z") / 1000,
      journal: { planFollowed: null, emotionBefore: null, emotionAfter: null, mistakes: [], lessons: "", rating: null, tags: [], notes: "", ...extra }, screenshots: [],
    });
    const s = journalStats([t("1", 200, { planFollowed: true, emotionBefore: "Calm" }), t("2", -100, { planFollowed: false, mistakes: ["Chased price"], emotionBefore: "Impatient" }), t("3", null)], "Africa/Gaborone", { "sweep-mss": "Liquidity Sweep + MSS" });
    expect(s.overall).toMatchObject({ trades: 2, expectancyR: 0.5, totalR: 1 });
    expect(s.openTrades).toBe(1);
    expect(s.planFollowedRate).toBe(0.5);
    expect(s.byModel[0]!.key).toBe("Liquidity Sweep + MSS");
    expect(s.bySession[0]!.key).toBe("London + New York");
    expect(s.byWeekday[0]!.key).toBe("Tuesday");
    expect(s.byMistake.find((x) => x.key === "Chased price")!.stats.totalR).toBe(-1);
    expect(s.byPlan.find((x) => x.key === "Plan followed")!.stats.totalR).toBe(2);
  });
});

describe("Stage 9 API", () => {
  let server: MockDeriv;
  let provider: DerivClient;
  let app: ReturnType<typeof buildApp>;
  let cookie = "";

  beforeAll(async () => {
    server = await startMockDeriv(0, { endEpoch: () => 1_800_000_000 });
    provider = new DerivClient({ url: server.url, now: () => 1_800_000_030_000 });
    const auth: AuthConfig = { adminEmail: "admin@example.com", adminPasswordHash: await hash(PASSWORD, { algorithm: 2 }), sessionSecret: "q".repeat(40) };
    app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", seriesCacheMs: 0, fetch: offline });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "admin@example.com", password: PASSWORD } });
    cookie = String(login.headers["set-cookie"]).split(";")[0]!;
  });
  afterAll(async () => {
    provider.close();
    await app.close();
    await server.close();
  });

  it("validates backtest requests", async () => {
    expect((await app.inject({ method: "POST", url: "/backtests", headers: { cookie }, payload: { symbol: "R_75", bars: 50 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/backtests", headers: { cookie }, payload: { symbol: "R_75", models: ["nope"] } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/backtests", headers: { cookie }, payload: { symbol: "frxEURUSD", costPips: 99 } })).statusCode).toBe(400);
  });

  it("runs a backtest in the background, reports it and records per-model validation", { timeout: 120_000 }, async () => {
    const start = await app.inject({ method: "POST", url: "/backtests", headers: { cookie }, payload: { symbol: "R_75", bars: 600, models: ["sweep-mss", "ote"], execution: "bars" } });
    expect(start.statusCode).toBe(200);
    const id = start.json().id;
    let run = start.json();
    const deadline = Date.now() + 100_000;
    while (run.status !== "done" && run.status !== "failed" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      run = (await app.inject({ method: "GET", url: `/backtests/${id}`, headers: { cookie } })).json();
    }
    expect(run.error ?? null).toBeNull();
    expect(run.status).toBe("done");
    expect(run.report.byModel.map((m: { modelId: string }) => m.modelId)).toEqual(["sweep-mss", "ote"]);
    expect(run.periodFrom).toBeLessThan(run.periodTo);
    expect(run.notes.join(" ")).toMatch(/only bars closed/);
    expect(Array.isArray(run.trades)).toBe(true);

    const list = await app.inject({ method: "GET", url: "/backtests", headers: { cookie } });
    expect(list.json().runs[0]).toMatchObject({ id, status: "done", trades: null });

    const vals = await app.inject({ method: "GET", url: "/validations?symbol=R_75", headers: { cookie } });
    expect(vals.json().validations.map((v: { modelId: string }) => v.modelId).sort()).toEqual(["ote", "sweep-mss"]);

    // The live setups now carry the verdict; validated only with a passing verdict.
    const setups = await app.inject({ method: "GET", url: "/setups?symbol=R_75", headers: { cookie } });
    const sm = setups.json().results.find((r: { modelId: string }) => r.modelId === "sweep-mss");
    expect(sm.validation.runId).toBe(id);
    expect(sm.statisticallyValidated).toBe(sm.validation.verdict === "validated");
    // A synthetic strategy with no backtest on this index: never recommended.
    const sc = setups.json().results.find((r: { modelId: string }) => r.modelId === "structure-continuation");
    expect(sc).toMatchObject({ statisticallyValidated: false, validation: null, role: "recommend" });
    expect(sc.recommendation).toMatchObject({ allowed: false });
    expect(sc.recommendation.reason).toMatch(/No backtest on this index/);
    expect(sm.recommendation.allowed).toBe(sm.statisticallyValidated && sm.derivStatus === "Confirmed setup");

    // Replay data: the exact bars the run used, and drawings saved per run.
    const bars = await app.inject({ method: "GET", url: `/backtests/${id}/bars`, headers: { cookie } });
    expect(bars.json().bars.length).toBeGreaterThanOrEqual(600);
    expect(bars.json().bars[0]).toHaveLength(5);
    expect(bars.json().decimals).toBe(2);
    const badDraw = await app.inject({ method: "PUT", url: `/backtests/${id}/drawings`, headers: { cookie }, payload: { drawings: [{ id: "a", type: "trend", color: "#4d8dff", t1: 1, p1: 2 }] } });
    expect(badDraw.statusCode).toBe(400);
    const draw = await app.inject({ method: "PUT", url: `/backtests/${id}/drawings`, headers: { cookie }, payload: { drawings: [{ id: "a", type: "hline", color: "#4d8dff", t1: 1, p1: 100.5 }, { id: "b", type: "note", color: "#d6aa4b", t1: 1, p1: 100, text: " Sweep here " }] } });
    expect(draw.json().drawings[1]).toEqual({ id: "b", type: "note", color: "#d6aa4b", t1: 1, p1: 100, text: "Sweep here" });
    expect((await app.inject({ method: "GET", url: `/backtests/${id}`, headers: { cookie } })).json().drawings).toHaveLength(2);

    expect((await app.inject({ method: "DELETE", url: `/backtests/${id}`, headers: { cookie } })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: "GET", url: "/validations?symbol=R_75", headers: { cookie } })).json().validations).toHaveLength(0);
  });

  it("journals a logged trade with notes, mistakes and a screenshot", async () => {
    const t = await app.inject({ method: "POST", url: "/trades", headers: { cookie }, payload: { symbol: "frxEURUSD", direction: "long", lots: 0.5, entry: 1.085, stop: 1.083, modelId: "sweep-mss" } });
    expect(t.statusCode).toBe(200);
    const id = t.json().id;
    const bad = await app.inject({ method: "PATCH", url: `/journal/${id}`, headers: { cookie }, payload: { rating: 0 } });
    expect(bad.statusCode).toBe(400);
    const p = await app.inject({ method: "PATCH", url: `/journal/${id}`, headers: { cookie }, payload: { planFollowed: false, emotionBefore: "Impatient", mistakes: ["Entered before confirmation"], lessons: "Wait for the close.", rating: 2 } });
    expect(p.json().journal).toMatchObject({ planFollowed: false, emotionBefore: "Impatient", rating: 2 });

    const fake = await app.inject({ method: "POST", url: `/journal/${id}/screenshots`, headers: { cookie }, payload: { mediaType: "image/png", imageBase64: Buffer.from("not an image").toString("base64") } });
    expect(fake.statusCode).toBe(400);
    const up = await app.inject({ method: "POST", url: `/journal/${id}/screenshots`, headers: { cookie }, payload: { mediaType: "image/png", imageBase64: PNG, caption: "5M entry" } });
    expect(up.statusCode).toBe(200);
    const img = await app.inject({ method: "GET", url: `/journal/screenshots/${up.json().id}`, headers: { cookie } });
    expect(img.headers["content-type"]).toBe("image/png");
    expect(img.rawPayload.subarray(1, 4).toString()).toBe("PNG");

    await app.inject({ method: "POST", url: `/trades/${id}/close`, headers: { cookie }, payload: { exit: 1.084 } });
    const j = await app.inject({ method: "GET", url: "/journal", headers: { cookie } });
    const b = j.json();
    expect(b.trades[0].screenshots).toHaveLength(1);
    expect(b.stats.overall).toMatchObject({ trades: 1, totalR: -0.5 });
    expect(b.stats.byMistake[0]).toMatchObject({ key: "Entered before confirmation" });
    expect(b.mistakes.length).toBeGreaterThan(5);
    expect((await app.inject({ method: "DELETE", url: `/journal/screenshots/${up.json().id}`, headers: { cookie } })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: "PATCH", url: `/journal/999`, headers: { cookie }, payload: { rating: 3 } })).statusCode).toBe(404);
  });
});
