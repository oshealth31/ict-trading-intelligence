import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { DerivClient } from "@ict/market-data";
import { startMockDeriv, type MockDeriv } from "@ict/market-data/testing";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";

const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

const NOW = 1_800_100_000; // a Tuesday (UTC)
const days = ["Mon", "Tue", "Wed", "Thu", "Fri"];

describe("Deriv Stage B: tick endpoints", () => {
  let server: MockDeriv;
  let provider: DerivClient;
  let app: ReturnType<typeof buildApp>;
  let cookie = "";
  const history: Array<[number, number]> = [];
  for (let e = NOW - 3600; e < NOW; e += 2) if (e < NOW - 600 || e >= NOW - 300) history.push([e, 40000 + (e % 50)]);

  beforeAll(async () => {
    server = await startMockDeriv(0, {
      tickHistory: () => history,
      tradingTimes: {
        markets: [
          { name: "Derived", submarkets: [
            { name: "Continuous Indices", symbols: [{ name: "Volatility 75 Index", underlying_symbol: "R_75", times: { open: ["00:00:00"], close: ["23:59:59"] }, trading_days: ["Sun", ...days, "Sat"] }] },
            { name: "Forex Basket", symbols: [{ name: "EUR Basket", underlying_symbol: "WLDEUR", times: { open: ["--"], close: ["--"] }, trading_days: days }] },
          ] },
        ],
      },
    });
    provider = new DerivClient({ url: server.url, now: () => NOW * 1000 });
    const auth = { adminEmail: "a@example.com", adminPasswordHash: await hash("a long enough passphrase", { algorithm: 2 }), sessionSecret: "s".repeat(40) };
    app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", fetch: offline, now: () => NOW * 1000 });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: "a long enough passphrase" } });
    cookie = String(login.headers["set-cookie"]).split(";")[0]!;
  });
  afterAll(async () => {
    provider.close();
    await server.close();
  });
  const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie } });

  it("returns cleaned tick history with the gap reported, not filled", async () => {
    const r = await get("/ticks?symbol=R_75&minutes=60");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.kind).toBe("ticks");
    expect(b.ticks.length).toBe(history.length);
    expect(b.report.intervalSec).toBe(2);
    expect(b.report.gaps).toEqual([{ from: NOW - 602, to: NOW - 300, seconds: 302, reason: "missing" }]);
  });

  it("validates tick queries", async () => {
    expect((await get("/ticks?symbol=R_75&minutes=500")).statusCode).toBe(400);
    expect((await get("/ticks")).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/ticks?symbol=R_75" })).statusCode).toBe(401);
  });

  it("serves bars built from ticks through /candles", async () => {
    const s = (await get("/candles?symbol=R_75&tf=30S&count=100")).json();
    expect(s.kind).toBe("aggregated");
    expect(s.candles.length).toBeGreaterThan(80);
    expect(s.tickReport.gaps).toHaveLength(1);
    const t = (await get("/candles?symbol=R_75&tf=100T&count=10")).json();
    expect(t.candles).toHaveLength(10);
    expect((await get("/candles?symbol=R_75&tf=7T")).json().error).toMatch(/100T/);
  });

  it("reports trading hours and open-now from the feed", async () => {
    const r = (await get("/trading-times?symbols=R_75,WLDEUR")).json();
    expect(r.source).toMatch(/trading_times/);
    expect(r.symbols).toEqual([
      { symbol: "R_75", name: "Volatility 75 Index", hours: "Every day, 00:00–23:59 GMT", openNow: true },
      { symbol: "WLDEUR", name: "EUR Basket", hours: "Mon, Tue, Wed, Thu, Fri, closed today", openNow: false },
    ]);
  });

  it("analyses bars built from ticks with closed bars only (Stage C)", async () => {
    const r = await get("/analysis?symbol=R_75&tf=100T&count=50");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.series.provenance).toBe("aggregated");
    expect(b.series.candles.at(-1).ticks).toBeGreaterThan(0);
    expect(b.notes.join(" ")).toMatch(/Bars built from ticks/);
    expect(b.notes.join(" ")).toMatch(/no Forex sessions/);
    const lastClosed = b.series.candles.filter((c: { complete: boolean }) => c.complete).at(-1).time;
    expect(b.analysis.detections.every((d: { confirmedAt: number }) => d.confirmedAt <= lastClosed)).toBe(true);
  });

  it("includes 30M in the synthetic top-down view (Stage C)", async () => {
    const before = server.received.length;
    await get("/analysis/mtf?symbol=R_75");
    expect(server.received.slice(before).some((m) => m.granularity === 1800)).toBe(true);
  });

  it("applies per-family engine settings to synthetic analysis (Stage D)", async () => {
    await get("/instruments?market=deriv&refresh=1");
    const boom = (await get("/analysis?symbol=BOOM1000&tf=1M")).json();
    expect(boom.analysis.params.atrMethod).toBe("median");
    expect(boom.analysis.params.spikeMultiple).toBe(6);
    expect(boom.notes.join(" ")).toMatch(/median range/);
    const vol = (await get("/analysis?symbol=R_75&tf=1M")).json();
    expect(vol.analysis.params.atrMethod).toBe("wilder");
    expect(vol.analysis.params.spikeMultiple).toBe(0);
  });

  it("validates concepts against history per instrument and timeframe, and caches the result (Stage D)", async () => {
    const r = await get("/validations/concepts?symbol=BOOM1000&tf=1M");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.family).toBe("boom-crash");
    expect(b.cached).toBe(false);
    expect(b.validation.results.map((x: { key: string }) => x.key)).toEqual(["fvg-fill", "swing-taken", "bos-follow-through", "ob-reaction", "sweep-reversal"]);
    expect(b.note).toMatch(/only to this instrument/);
    expect((await get("/validations/concepts?symbol=BOOM1000&tf=1M")).json().cached).toBe(true);
    // Shown alongside the analysis for the same instrument and timeframe only.
    expect((await get("/analysis?symbol=BOOM1000&tf=1M")).json().conceptValidation.symbol).toBe("BOOM1000");
    expect((await get("/analysis?symbol=R_75&tf=1M")).json().conceptValidation).toBeNull();
    expect((await get("/validations/concepts?symbol=BOOM1000&tf=100T")).statusCode).toBe(400);
  });

  it("backtests only the strategies that apply to the index's family (Stage E)", async () => {
    await get("/instruments?market=deriv&refresh=1");
    const post = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/backtests", headers: { cookie }, payload });
    const bad = await post({ symbol: "BOOM1000", bars: 600, models: ["displacement-fvg"] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/post-spike/);
    const ok = await post({ symbol: "BOOM1000", bars: 600, models: ["post-spike", "structure-continuation"] });
    expect(ok.statusCode).toBe(200);
    const id = ok.json().id;
    let run: { status: string; report?: { byModel: Array<{ modelId: string }> }; error?: string } = { status: "queued" };
    for (let i = 0; i < 200 && !["done", "failed"].includes(run.status); i++) {
      await new Promise((r) => setTimeout(r, 50));
      run = (await get(`/backtests/${id}`)).json();
    }
    expect(run.error ?? null).toBeNull();
    expect(run.report!.byModel.map((m) => m.modelId)).toEqual(["post-spike", "structure-continuation"]);
  }, 30_000);

  it("shows live subscription health", async () => {
    const r = (await get("/ticks/health")).json();
    expect(r.feed.provider).toBe("deriv");
    expect(Array.isArray(r.subscriptions)).toBe(true);
  });
});
