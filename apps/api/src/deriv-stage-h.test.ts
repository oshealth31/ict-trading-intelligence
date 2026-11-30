import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { DerivClient } from "@ict/market-data";
import { startMockDeriv, type MockDeriv } from "@ict/market-data/testing";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";
import { headline, mapLimit, spikeSummary, summariseDeriv, summariseForex, validateDashboardWatchlist, DEFAULT_DASHBOARD_WATCHLIST } from "./dashboard";

const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

const NOW = 1_800_100_000;
const NO_TRADE = "NO TRADE — The required ICT conditions have not been confirmed.";

/** A seeded walk on any granularity, with an upward spike every 137 bars. */
function candles(g: number, end: number, count: number) {
  const out: Array<{ epoch: number; open: number; high: number; low: number; close: number }> = [];
  const last = end - (end % g);
  let seed = 5 + g;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let p = 10000;
  for (let i = count - 1; i >= 0; i--) {
    const epoch = last - i * g;
    const open = p;
    const spike = epoch / g % 137 === 0;
    const close = spike ? p + 40 : p + (rnd() - 0.5) * 4;
    const high = Math.max(open, close) + rnd();
    const low = Math.min(open, close) - rnd();
    out.push({ epoch, open, high, low, close });
    p = close;
  }
  return out;
}

describe("Stage H: dashboard summarisers", () => {
  it("validates the watchlist and keeps the markets apart", () => {
    const cur = DEFAULT_DASHBOARD_WATCHLIST;
    expect(validateDashboardWatchlist({ deriv: ["frxEURUSD"] }, cur)).toEqual({ ok: false, error: "The synthetic list takes Deriv synthetic indices only." });
    expect(validateDashboardWatchlist({ forex: ["R_75"] }, cur)).toMatchObject({ ok: false });
    expect(validateDashboardWatchlist({ deriv: ["a1", "a2", "a3", "a4", "a5", "a6", "a7"] }, cur)).toMatchObject({ ok: false });
    expect(validateDashboardWatchlist({ deriv: ["R_75", "R_75", "stpRNG"] }, cur)).toEqual({ ok: true, value: { forex: cur.forex, deriv: ["R_75", "stpRNG"] } });
  });

  it("runs at most `limit` jobs at once and keeps order", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50]);
    expect(peak).toBe(2);
  });

  it("Forex: confirmed first, blocked setups marked, errors kept", () => {
    const f = summariseForex({
      symbol: "frxEURUSD",
      ok: true,
      results: [
        { modelId: "ote", modelName: "OTE", status: "Potential setup", direction: "SELL", plan: null, statisticallyValidated: false },
        { modelId: "sb", modelName: "Silver Bullet", status: "Confirmed setup", direction: "SELL", plan: { rr: 2.4 }, statisticallyValidated: false },
        { modelId: "j", modelName: "Judas", status: "No trade", direction: null, plan: null, statisticallyValidated: false, risk: { blocked: true } },
      ],
    });
    expect(f.highlights.map((h) => h.modelId)).toEqual(["sb", "ote"]);
    expect(f.highlights[0]!.rr).toBe(2.4);
    expect(f.counts).toEqual({ confirmed: 1, developing: 1, noTrade: 1, blocked: 1 });
    expect(summariseForex({ symbol: "frxGBPUSD", ok: false, error: "feed down" }).error).toBe("feed down");
  });

  it("Deriv: direction words only for recommended setups", () => {
    const d = summariseDeriv({
      symbol: "R_75",
      ok: true,
      family: "volatility",
      results: [
        { modelId: "a", modelName: "A", status: "Confirmed setup", derivStatus: "Confirmed setup", direction: "BUY", plan: null, statisticallyValidated: false, role: "recommend", recommendation: { allowed: false, reason: "Not validated" } },
        { modelId: "b", modelName: "B", status: "Confirmed setup", derivStatus: "Confirmed setup", direction: "SELL", plan: null, statisticallyValidated: true, role: "recommend", recommendation: { allowed: true, reason: "ok" } },
        { modelId: "c", modelName: "C", status: "Potential setup", derivStatus: "Monitoring", direction: "BUY", plan: null, statisticallyValidated: false, role: "evaluate-only", recommendation: { allowed: false, reason: "eval" } },
      ],
    });
    expect(d.strategies.map((s) => [s.modelId, s.direction])).toEqual([["b", "SELL"], ["a", null], ["c", null]]);
    expect(d.counts).toEqual({ confirmed: 2, monitoring: 1, recommended: 1, validatedStrategies: 1 });
    expect(d.spikes).toBeNull(); // not a spike family
  });

  it("records past spikes without timing the next one", () => {
    const bars = candles(60, NOW, 300).map((c) => ({ time: c.epoch, open: c.open, high: c.high, low: c.low, close: c.close }));
    const s = spikeSummary(bars);
    expect(s.count).toBeGreaterThanOrEqual(2);
    expect(s.direction).toBe("up");
    expect(s.lastAt! % (137 * 60)).toBe(0);
    expect(s.note).toContain("never predicted");
    expect(s).not.toHaveProperty("next");
  });

  it("headlines use the NO TRADE message when nothing qualifies", () => {
    const f = summariseForex({ symbol: "frxEURUSD", ok: true, results: [] });
    const d = summariseDeriv({ symbol: "R_75", ok: true, results: [] });
    expect(headline([f], [d])).toEqual({ forex: NO_TRADE, deriv: NO_TRADE });
    const confirmedOnly = summariseDeriv({ symbol: "R_75", ok: true, results: [{ modelId: "a", modelName: "A", status: "Confirmed setup", derivStatus: "Confirmed setup", direction: "BUY", plan: null, statisticallyValidated: false, recommendation: { allowed: false, reason: "" } }] });
    expect(headline([], [confirmedOnly]).deriv).toContain("study only");
  });
});

describe("Stage H: /dashboard", () => {
  let server: MockDeriv;
  let provider: DerivClient;
  let app: ReturnType<typeof buildApp>;
  let cookie = "";

  beforeAll(async () => {
    server = await startMockDeriv(0, { endEpoch: () => NOW, candles });
    provider = new DerivClient({ url: server.url, now: () => NOW * 1000 });
    const auth = { adminEmail: "a@example.com", adminPasswordHash: await hash("a long enough passphrase", { algorithm: 2 }), sessionSecret: "s".repeat(40) };
    app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", fetch: offline, now: () => NOW * 1000, dashboardRetryMs: 0 });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: "a long enough passphrase" } });
    cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    await app.inject({ method: "GET", url: "/instruments?refresh=1", headers: { cookie } });
  });
  afterAll(async () => {
    provider.close();
    await server.close();
  });
  const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie } });
  const put = (url: string, payload: unknown) => app.inject({ method: "PUT", url, headers: { cookie }, payload: payload as Record<string, unknown> });

  it("needs a session", async () => {
    expect((await app.inject({ method: "GET", url: "/dashboard" })).statusCode).toBe(401);
  });

  it("saves a watchlist and refuses symbols the feed does not offer", async () => {
    expect((await get("/dashboard/watchlist")).json().watchlist).toEqual(DEFAULT_DASHBOARD_WATCHLIST);
    const bad = await put("/dashboard/watchlist", { deriv: ["R_75", "NOPE_1"] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain("NOPE_1");
    const ok = await put("/dashboard/watchlist", { forex: ["frxEURUSD"], deriv: ["R_75", "BOOM1000"] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().watchlist).toEqual({ forex: ["frxEURUSD"], deriv: ["R_75", "BOOM1000"] });
  });

  it("summarises both markets separately from real engine output", async () => {
    const res = await get("/dashboard");
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d.cached).toBe(false);
    expect(d.notice).toContain("No order is ever placed");
    expect(d.forex.items.map((i: { symbol: string }) => i.symbol)).toEqual(["frxEURUSD"]);
    expect(d.deriv.items.map((i: { symbol: string }) => i.symbol)).toEqual(["R_75", "BOOM1000"]);

    const eur = d.forex.items[0];
    expect(eur.error).toBeNull();
    expect(typeof eur.price).toBe("number");
    expect(eur.decimals).toBe(5);

    const [r75, boom] = d.deriv.items;
    expect(r75.family).toBe("volatility");
    expect(boom.family).toBe("boom-crash");
    expect(r75.spikes).toBeNull();
    expect(boom.spikes.count).toBeGreaterThan(0);
    // No backtests yet: nothing validated, so nothing recommended and no direction words.
    for (const item of [r75, boom]) {
      expect(item.counts.recommended).toBe(0);
      for (const s of item.strategies) expect(s.direction).toBeNull();
    }
    // The drift rule and family filters reach the dashboard: Boom has no unicorn.
    expect(boom.strategies.map((s: { modelId: string }) => s.modelId)).not.toContain("unicorn");
    expect(r75.strategies.map((s: { modelId: string }) => s.modelId)).not.toContain("post-spike");

    expect(d.deriv.catalogue.total).toBe(2);
    expect(d.risk.open).toEqual({ forex: 0, deriv: 0 });
    expect(d.alerts.unread).toBe(0);
    expect(d.system.storage).toBe("memory");
  });

  it("agrees with /setups for every strategy on each index", async () => {
    const d = (await get("/dashboard?refresh=1")).json();
    for (const item of d.deriv.items) {
      const s = (await get(`/setups?symbol=${item.symbol}`)).json();
      const fromSetups = Object.fromEntries(s.results.map((r: { modelId: string; derivStatus: string }) => [r.modelId, r.derivStatus]));
      const fromDash = Object.fromEntries(item.strategies.map((x: { modelId: string; status: string }) => [x.modelId, x.status]));
      expect(fromDash).toEqual(fromSetups);
    }
  });

  it("hides statuses when a higher timeframe cannot be loaded", async () => {
    const store = createMemoryStore();
    // A feed whose daily candles always fail: the monthly, weekly and daily charts are missing.
    const flaky = await startMockDeriv(0, { endEpoch: () => NOW, candles, candleError: (g) => (g === 86400 ? { code: "RateLimit", message: "Rate limit reached." } : null) });
    const p2 = new DerivClient({ url: flaky.url, now: () => NOW * 1000 });
    const auth = { adminEmail: "a@example.com", adminPasswordHash: await hash("a long enough passphrase", { algorithm: 2 }), sessionSecret: "s".repeat(40) };
    const app2 = buildApp({ provider: p2, store, auth, storeKind: "memory", fetch: offline, now: () => NOW * 1000, dashboardRetryMs: 0 });
    const login = await app2.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: "a long enough passphrase" } });
    const c2 = String(login.headers["set-cookie"]).split(";")[0]!;
    await app2.inject({ method: "GET", url: "/instruments?refresh=1", headers: { cookie: c2 } });
    await app2.inject({ method: "PUT", url: "/dashboard/watchlist", headers: { cookie: c2 }, payload: { forex: [], deriv: ["R_75"] } });
    const d = (await app2.inject({ method: "GET", url: "/dashboard", headers: { cookie: c2 } })).json();
    const item = d.deriv.items[0];
    expect(item.error).toMatch(/Statuses are hidden/);
    expect(item.strategies).toEqual([]);
    expect(item.missing).toEqual(expect.arrayContaining(["D"]));
    p2.close();
    await flaky.close();
  }, 60_000);

  it("serves the cached summary within 90 seconds, and rebuilds on refresh", async () => {
    expect((await get("/dashboard")).json().cached).toBe(true);
    expect((await get("/dashboard?refresh=1")).json().cached).toBe(false);
  });
});
