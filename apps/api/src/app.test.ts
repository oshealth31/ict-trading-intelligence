import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { DerivClient } from "@ict/market-data";
import { startMockDeriv, type MockDeriv } from "@ict/market-data/testing";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";
import { FakeLlm } from "@ict/ai-analyst";
import type { AuthConfig } from "./auth";

const PASSWORD = "correct horse battery staple";
const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

describe("API with a mock Deriv feed", () => {
  let server: MockDeriv;
  let provider: DerivClient;
  let app: ReturnType<typeof buildApp>;
  let auth: AuthConfig;
  let cookie = "";
  const store = createMemoryStore();

  beforeAll(async () => {
    server = await startMockDeriv();
    provider = new DerivClient({ url: server.url, backoffBaseMs: 5, backoffMaxMs: 10, unavailableAfter: 2, requestTimeoutMs: 1000, now: () => 1_800_000_030_000 });
    auth = { adminEmail: "admin@example.com", adminPasswordHash: await hash(PASSWORD, { algorithm: 2 }), sessionSecret: "x".repeat(40) };
    // The official calendar files are unreachable in tests: the snapshot is used.
    app = buildApp({ provider, store, auth, storeKind: "memory", seriesCacheMs: 0, fetch: offline });
  });
  afterAll(async () => {
    provider.close();
    await app.close();
    await server.close();
  });

  it("serves health publicly and reports analysis-only mode", async () => {
    const r = await app.inject({ method: "GET", url: "/health" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ mode: "analysis-only", auth: "configured", storage: "memory" });
  });

  it("requires sign-in for data endpoints", async () => {
    const r = await app.inject({ method: "GET", url: "/instruments" });
    expect(r.statusCode).toBe(401);
  });

  it("rejects wrong credentials and records the attempt", async () => {
    const r = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "admin@example.com", password: "wrong password" } });
    expect(r.statusCode).toBe(401);
  });

  it("signs in with an httpOnly session cookie", async () => {
    const r = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "Admin@Example.com", password: PASSWORD } });
    expect(r.statusCode).toBe(200);
    const set = String(r.headers["set-cookie"]);
    expect(set).toMatch(/ict_session=/);
    expect(set).toMatch(/HttpOnly/i);
    cookie = set.split(";")[0]!;
    const me = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie } });
    expect(me.json()).toMatchObject({ email: "admin@example.com", role: "admin" });
  });

  it("rejects a tampered session", async () => {
    const r = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: cookie.slice(0, -3) + "abc" } });
    expect(r.statusCode).toBe(401);
  });

  it("lists discovered instruments by market", async () => {
    const r = await app.inject({ method: "GET", url: "/instruments?market=deriv", headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.source).toBe("provider");
    expect(body.instruments.map((i: { apiSymbol: string }) => i.apiSymbol)).toEqual(["BOOM1000", "R_75"]);
  });

  it("returns provider candles labelled historical and stores complete bars", async () => {
    const r = await app.inject({ method: "GET", url: "/candles?symbol=R_75&tf=5M&count=6", headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ provenance: "historical", source: "provider", timeframe: "5M" });
    expect(body.candles).toHaveLength(6);
    const stored = await store.getCandles("R_75", "5M", 10);
    expect(stored.candles.length).toBe(body.candles.filter((c: { complete: boolean }) => c.complete).length);
  });

  it("validates input", async () => {
    expect((await app.inject({ method: "GET", url: "/candles?symbol=R_75&tf=7M", headers: { cookie } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/candles?symbol=bad%20sym", headers: { cookie } })).statusCode).toBe(400);
  });

  it("passes provider errors through instead of returning data", async () => {
    const r = await app.inject({ method: "GET", url: "/candles?symbol=BAD&tf=1M", headers: { cookie } });
    expect(r.statusCode).toBe(400);
    expect(r.json().code).toBe("InvalidSymbol");
  });

  it("analyses closed bars only and returns evidence-backed detections", async () => {
    const r = await app.inject({ method: "GET", url: "/analysis?symbol=R_75&tf=5M&count=60", headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.market).toBe("deriv");
    expect(body.analysis.engineVersion).toBe("0.5.0");
    const closed = body.series.candles.filter((c: { complete: boolean }) => c.complete);
    expect(body.analysis.barCount).toBe(closed.length);
    expect(body.analysis.asOf).toBe(closed.at(-1).time);
    expect(body.notes.join(" ")).toMatch(/chart-based/);
    for (const d of body.analysis.detections) expect(d.evidence.rule).toBeTruthy();
  });

  it("builds a multi-timeframe view with top-down steps", async () => {
    const r = await app.inject({ method: "GET", url: "/analysis/mtf?symbol=frxEURUSD", headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.market).toBe("forex");
    expect(body.mtf.views.map((v: { timeframe: string }) => v.timeframe)).toEqual(["M", "W", "D", "4H", "1H", "15M", "5M", "1M"]);
    expect(body.mtf.steps).toHaveLength(10);
  });

  it("lists the seven model definitions", async () => {
    const r = await app.inject({ method: "GET", url: "/models", headers: { cookie } });
    expect(r.json().map((m: { id: string }) => m.id)).toHaveLength(7);
    expect(r.json()[0].conditions.length).toBeGreaterThan(3);
  });

  it("evaluates the family's synthetic strategies, with Deriv statuses and a recommendation gate", async () => {
    await app.inject({ method: "GET", url: "/instruments?market=deriv&refresh=1", headers: { cookie } });
    const r = await app.inject({ method: "GET", url: "/setups?symbol=R_75", headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.family).toBe("volatility");
    expect(body.results.map((x: { modelId: string }) => x.modelId)).toEqual(["structure-continuation", "sweep-mss", "displacement-fvg", "ob-retest", "ote", "unicorn", "ict-2022", "silver-bullet-utc"]);
    expect(body.excluded.map((x: { modelId: string }) => x.modelId)).toEqual(["post-spike"]);
    for (const x of body.results) {
      expect(["Monitoring", "Confirmed setup", "No trade"]).toContain(x.derivStatus);
      expect(x.statisticallyValidated).toBe(false);
      expect(x.recommendation.allowed).toBe(false);
    }
    const sb = body.results.find((x: { modelId: string }) => x.modelId === "silver-bullet-utc");
    expect(sb.role).toBe("evaluate-only");
    expect(sb.recommendation.reason).toMatch(/Evaluated only/);
    // Forex keeps its seven models.
    expect((await app.inject({ method: "GET", url: "/setups?symbol=frxEURUSD", headers: { cookie } })).json().results).toHaveLength(7);
  });

  it("answers with the engine summary when no AI key is configured", async () => {
    const r = await app.inject({ method: "POST", url: "/ai/ask", headers: { cookie }, payload: { symbol: "R_75", question: "What is the bias?" } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.source).toBe("engine-summary");
    expect(body.provenance).toBe("engine-facts");
    expect(body.warnings[0]).toMatch(/not configured/);
  });

  it("refuses screenshot analysis without an AI key", async () => {
    const r = await app.inject({ method: "POST", url: "/ai/screenshot", headers: { cookie }, payload: { imageBase64: "AAAA", mediaType: "image/png" } });
    expect(r.statusCode).toBe(503);
  });

  it("validates AI questions", async () => {
    const r = await app.inject({ method: "POST", url: "/ai/ask", headers: { cookie }, payload: { symbol: "R_75", question: "" } });
    expect(r.statusCode).toBe(400);
  });

  it("returns the conservative default risk profile and validates updates", async () => {
    const r = await app.inject({ method: "GET", url: "/risk/profile", headers: { cookie } });
    expect(r.json()).toMatchObject({ accountCurrency: "USD", riskPct: 0.5, minRR: 2 });
    const bad = await app.inject({ method: "PUT", url: "/risk/profile", headers: { cookie }, payload: { riskPct: 50 } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: "PUT", url: "/risk/profile", headers: { cookie }, payload: { balance: 20000, riskPct: 1 } });
    expect(ok.json()).toMatchObject({ balance: 20000, riskPct: 1 });
  });

  it("sizes a Forex position from the profile and runs the protections", async () => {
    const r = await app.inject({ method: "POST", url: "/risk/size", headers: { cookie }, payload: { symbol: "frxEURUSD", entry: 1.085, stop: 1.083, target: 1.089 } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.size).toMatchObject({ lots: 1, actualRisk: 200, rr: 2 }); // $20,000 × 1% over 20 pips
    expect(body.evaluation.allowed).toBe(true);
  });

  it("sizes synthetic indices as Deriv multiplier contracts (Stage F), never as lots", async () => {
    const r = await app.inject({ method: "POST", url: "/risk/size", headers: { cookie }, payload: { symbol: "R_75", entry: 100, stop: 99.9 } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ market: "deriv", sizing: { contractType: "MULTUP" } });
    expect(r.json().lots).toBeUndefined();
  });

  it("logs and closes trades, and the cooldown blocks the next trade after a loss", async () => {
    const t = await app.inject({ method: "POST", url: "/trades", headers: { cookie }, payload: { symbol: "frxEURUSD", direction: "long", lots: 0.5, entry: 1.085, stop: 1.083 } });
    expect(t.statusCode).toBe(200);
    expect(t.json().riskAmount).toBe(100);
    const wrong = await app.inject({ method: "POST", url: "/trades", headers: { cookie }, payload: { symbol: "frxEURUSD", direction: "long", lots: 0.5, entry: 1.083, stop: 1.085 } });
    expect(wrong.statusCode).toBe(400);
    const c = await app.inject({ method: "POST", url: `/trades/${t.json().id}/close`, headers: { cookie }, payload: { exit: 1.084 } });
    expect(c.json().pnl).toBe(-50);
    const status = await app.inject({ method: "GET", url: "/risk/status", headers: { cookie } });
    expect(status.json().summary).toMatchObject({ todayPnl: -50, tradesToday: 1 });
    const next = await app.inject({ method: "POST", url: "/risk/size", headers: { cookie }, payload: { symbol: "frxEURUSD", entry: 1.085, stop: 1.083, target: 1.089 } });
    expect(next.json().evaluation.allowed).toBe(false);
    expect(next.json().evaluation.checks.find((x: { id: string }) => x.id === "cooldown").result).toBe("fail");
  });

  it("serves stored bars labelled stale when the feed goes down, and 503 when nothing is stored", async () => {
    await server.close();
    // Wait for the client to give up.
    const start = Date.now();
    while (provider.status().state !== "unavailable" && Date.now() - start < 3000) await new Promise((r) => setTimeout(r, 10));
    expect(provider.status().state).toBe("unavailable");

    const stale = await app.inject({ method: "GET", url: "/candles?symbol=R_75&tf=5M&count=6", headers: { cookie } });
    expect(stale.statusCode).toBe(200);
    expect(stale.json()).toMatchObject({ provenance: "stale", source: "storage" });
    expect(stale.json().warning).toMatch(/Feed unavailable/);

    const none = await app.inject({ method: "GET", url: "/candles?symbol=R_75&tf=2H", headers: { cookie } });
    expect(none.statusCode).toBe(503);
    expect(none.json().provenance).toBe("unavailable");
  });

  it("rate-limits repeated failed logins", async () => {
    let last = 0;
    for (let i = 0; i < 6; i++) {
      last = (await app.inject({ method: "POST", url: "/auth/login", payload: { email: "x@example.com", password: "nope" }, remoteAddress: "10.0.0.9" })).statusCode;
    }
    expect(last).toBe(429);
  });
});

describe("API without sign-in configured", () => {
  it("refuses protected endpoints with 503 instead of opening them", async () => {
    const server = await startMockDeriv();
    const provider = new DerivClient({ url: server.url });
    const app = buildApp({ provider, store: createMemoryStore(), auth: null, storeKind: "memory" });
    const r = await app.inject({ method: "GET", url: "/instruments" });
    expect(r.statusCode).toBe(503);
    provider.close();
    await app.close();
    await server.close();
  });
});

describe("live stream", () => {
  it("relays provider ticks to the browser as server-sent events", async () => {
    const server = await startMockDeriv();
    const provider = new DerivClient({ url: server.url, now: () => 1_800_000_030_000 });
    const auth: AuthConfig = { adminEmail: "a@example.com", adminPasswordHash: await hash(PASSWORD, { algorithm: 2 }), sessionSecret: "y".repeat(40) };
    const app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", sseHeartbeatMs: 50 });
    const addr = await app.listen({ port: 0, host: "127.0.0.1" });
    const login = await fetch(`${addr}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@example.com", password: PASSWORD }) });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const ctrl = new AbortController();
    const res = await fetch(`${addr}/stream?symbols=R_75`, { headers: { cookie }, signal: ctrl.signal });
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = res.body!.getReader();
    let text = "";
    const deadline = Date.now() + 3000;
    let pushed = false;
    while (Date.now() < deadline && !(text.includes("event: tick") && text.includes("41005"))) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
      if (!pushed && text.includes("event: tick")) {
        server.pushTick("R_75", 1_800_000_004, 41005);
        pushed = true;
      }
    }
    expect(text).toMatch(/event: status/);
    expect(text).toMatch(/"quote":41005/);
    ctrl.abort();
    provider.close();
    await app.close();
    await server.close();
  });
});

describe("AI analyst endpoint with a model", () => {
  it("guards the AI's answer: invented prices removed, NO TRADE enforced, exchange stored", async () => {
    const server = await startMockDeriv(0, { endEpoch: () => Math.floor(Date.now() / 1000) });
    const provider = new DerivClient({ url: server.url });
    const auth: AuthConfig = { adminEmail: "a@example.com", adminPasswordHash: await hash(PASSWORD, { algorithm: 2 }), sessionSecret: "z".repeat(40) };
    const store = createMemoryStore();
    const saved: unknown[] = [];
    store.saveAiMessage = async (m) => void saved.push(m);
    const llm = new FakeLlm(() => ({ answer: "Buy now at 123.45678, it is guaranteed.", citedFacts: ["instrument"], recommendModelId: "sweep-mss" }));
    const app = buildApp({ provider, store, auth, storeKind: "memory", llm, seriesCacheMs: 0, fetch: offline });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: PASSWORD } });
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const r = await app.inject({ method: "POST", url: "/ai/ask", headers: { cookie }, payload: { symbol: "R_75", question: "Should I buy?" } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.source).toBe("ai");
    expect(body.answer).not.toContain("123.45678");
    expect(body.answer).not.toMatch(/guaranteed/i);
    expect(body.answer).toContain("NO TRADE — The required ICT conditions have not been confirmed.");
    expect(body.recommendation).toBeNull();
    expect(llm.requests[0]!.messages.at(-1)!.text).toContain("<facts>");
    expect(saved).toHaveLength(1);
    provider.close();
    await app.close();
    await server.close();
  });
});
