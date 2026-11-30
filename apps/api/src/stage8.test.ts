import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { DerivClient } from "@ict/market-data";
import { startMockDeriv, type MockDeriv } from "@ict/market-data/testing";
import type { Analysis, Detection } from "@ict/ict-engine";
import type { ModelResult } from "@ict/ict-models";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";
import { createCalendarService } from "./calendar-service";
import { createAlertService, DEFAULT_ALERT_SETTINGS, validateAlertSettings, type SymbolSnapshot } from "./alerts/service";
import { detectAnalysisAlerts, detectNewsAlerts, detectSetupAlerts, ALERT_KINDS } from "./alerts/detect";
import { telegramChannel, type AlertChannel } from "./alerts/channels";
import type { AuthConfig } from "./auth";

const PASSWORD = "correct horse battery staple";
const T0 = Date.parse("2026-12-04T12:00:00Z"); // NFP day, 08:30 ET = 13:30 UTC

const ICS = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;TZID=US-Eastern:20261204T083000\nSUMMARY:Employment Situation for November 2026\nEND:VEVENT\nEND:VCALENDAR";

function fakeFetch(handler: (url: string, init?: RequestInit) => { status: number; body: string } | Error) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const r = handler(url, init);
    if (r instanceof Error) throw r;
    return new Response(r.body, { status: r.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("calendar service", () => {
  it("downloads the official files once, then serves the cached copy", async () => {
    const store = createMemoryStore();
    const { f, calls } = fakeFetch((url) => (url.includes("bls.ics") ? { status: 200, body: ICS } : new Error("unreachable")));
    const cal = createCalendarService({ store, fetch: f, now: () => T0 });
    const a = await cal.all("me");
    const bls = a.sources.find((s) => s.key === "bls")!;
    expect(bls.state).toBe("live");
    expect(a.sources.find((s) => s.key === "bea")!.state).toBe("snapshot");
    expect(a.events.find((e) => e.title.startsWith("Non-farm"))!.provenance).toBe("official-feed");
    expect(calls.find((c) => c.url.includes("bls.ics"))!.init?.headers).toMatchObject({ "User-Agent": expect.stringContaining("ict-trading-intelligence") });
    const n = calls.length;
    await cal.all("me");
    expect(calls.length).toBe(n); // cached; failures are not retried within 15 minutes either
  });

  it("falls back to the last good copy, labelled, when a refresh fails", async () => {
    const store = createMemoryStore();
    await store.saveCache("feed:bls", ICS, T0 / 1000 - 7 * 3600);
    const { f } = fakeFetch(() => ({ status: 503, body: "" }));
    const cal = createCalendarService({ store, fetch: f, now: () => T0 });
    const s = (await cal.all("me")).sources.find((x) => x.key === "bls")!;
    expect(s.state).toBe("cached");
    expect(s.detail).toMatch(/HTTP 503/);
  });

  it("rejects a downloaded file with no recognised releases instead of caching it", async () => {
    const store = createMemoryStore();
    const { f } = fakeFetch(() => ({ status: 200, body: "<html>maintenance</html>" }));
    const cal = createCalendarService({ store, fetch: f, now: () => T0 });
    expect((await cal.all("me")).sources.find((x) => x.key === "bls")!.state).toBe("snapshot");
    expect(await store.getCache("feed:bls")).toBeNull();
  });

  it("produces blackout windows for the risk engine from your rules", async () => {
    const store = createMemoryStore();
    const { f } = fakeFetch(() => new Error("offline"));
    const cal = createCalendarService({ store, fetch: f, now: () => T0 });
    await store.saveSetting("me", "blackout", { high: { minutesBefore: 60, minutesAfter: 15 }, medium: null, low: null });
    const ctx = await cal.newsContext("me");
    expect(ctx.connected).toBe(true);
    const nfp = ctx.windows.find((w) => w.title.startsWith("Non-farm"))!;
    expect(nfp.from).toBe(Date.parse("2026-12-04T12:30:00Z") / 1000);
    expect(nfp.to).toBe(Date.parse("2026-12-04T13:45:00Z") / 1000);
  });
});

describe("alert detection", () => {
  const det = (p: Partial<Detection>): Detection => ({ id: "d1", concept: "liquidity-sweep", direction: "bullish", timeframe: "15M", formedAt: 100, confirmedAt: 200, low: 1.08, high: 1.08, states: [{ state: "open", at: 200 }], evidence: { rule: "", params: {}, bars: [] }, explanation: "Swept the low.", tags: {}, ...p });
  const analysis = (detections: Detection[], targets: Analysis["liquidityTargets"] = { above: null, below: null }): Analysis =>
    ({ engineVersion: "x", timeframe: "15M", params: { atrPeriod: 2 } as Analysis["params"], asOf: 300, barCount: 3, trend: null, lastStructure: null, dealingRange: null, detections, liquidityTargets: targets }) as Analysis;
  const bars = [100, 200, 300].map((t) => ({ time: t, open: 1.085, high: 1.086, low: 1.084, close: 1.085 }));
  const kinds = new Set(ALERT_KINDS);

  it("reports only detections confirmed after the watermark, with the not-a-reversal caveat", () => {
    const a = analysis([det({ id: "old", confirmedAt: 100 }), det({ id: "new", confirmedAt: 300 }), det({ id: "m", concept: "mss", confirmedAt: 300 }), det({ id: "f", concept: "fvg", low: 1.083, high: 1.084, confirmedAt: 300 })]);
    const out = detectAnalysisAlerts({ symbol: "frxEURUSD", label: "EUR/USD", analysis: a, bars, since: 200, kinds, approachAtr: 0.5, decimals: 5 });
    expect(out.map((o) => o.kind)).toEqual(["liquidity-sweep", "mss", "fvg"]);
    expect(out[0]!.body).toMatch(/not a confirmed reversal/);
    expect(out[2]!.title).toContain("1.08300–1.08400");
  });

  it("flags price approaching untaken liquidity within the ATR threshold only", () => {
    const near = det({ id: "eqh", concept: "equal-highs", low: 1.0855, high: 1.0855 });
    const far = det({ id: "pdl", concept: "pdl", low: 1.07, high: 1.07 });
    const out = detectAnalysisAlerts({ symbol: "frxEURUSD", label: "EUR/USD", analysis: analysis([], { above: near, below: far }), bars, since: 999, kinds, approachAtr: 0.5, decimals: 5 });
    expect(out).toHaveLength(1);
    expect(out[0]!.dedupeKey).toBe("approach:frxEURUSD:eqh");
  });

  const result = (status: ModelResult["status"], extra: Partial<ModelResult> = {}): ModelResult =>
    ({ modelId: "silver-bullet", modelName: "Silver Bullet", market: "forex", status, direction: "bullish", conditions: [], plan: null, lifecycle: { state: "pending" }, reasonsFor: [], reasonsAgainst: [], invalidation: "Close below the sweep low.", entryTimeframe: "5M", confirmationTimeframe: "15M", confirmedAt: null, asOf: 300, setupKey: "sb-1", statisticallyValidated: false, notes: [], ...extra }) as ModelResult;

  it("alerts on status transitions, never on first sight", () => {
    const base = { symbol: "frxEURUSD", label: "EUR/USD", market: "forex" as const, kinds, models: [], decimals: 5 };
    expect(detectSetupAlerts({ ...base, results: [result("Confirmed setup")], previous: new Map() })).toHaveLength(0);
    const plan = { direction: "bullish" as const, entry: { low: 1.084, high: 1.085, refined: 1.0845, source: "fvg" }, stop: 1.083, stopReason: "", targets: [{ price: 1.088, label: "TP1", source: "" }], rr: 2.3 } as unknown as ModelResult["plan"];
    const c = detectSetupAlerts({ ...base, results: [result("Confirmed setup", { plan })], previous: new Map([["silver-bullet", "Awaiting confirmation"]]) });
    expect(c[0]!.kind).toBe("setup-valid");
    expect(c[0]!.body).toMatch(/BUY zone 1.08400–1.08500, stop 1.08300, TP1 1.08800/);
    expect(c[0]!.body).toMatch(/no order is placed/);
    expect(detectSetupAlerts({ ...base, results: [result("Active trade")], previous: new Map([["silver-bullet", "Confirmed setup"]]) })[0]!.kind).toBe("entry-zone");
    expect(detectSetupAlerts({ ...base, results: [result("Setup invalidated")], previous: new Map([["silver-bullet", "Confirmed setup"]]) })[0]!.kind).toBe("setup-invalidated");
    expect(detectSetupAlerts({ ...base, models: ["unicorn"], results: [result("Confirmed setup")], previous: new Map([["silver-bullet", "Awaiting confirmation"]]) })).toHaveLength(0);
    // Deriv only knows Monitoring / Confirmed / No trade.
    expect(detectSetupAlerts({ ...base, market: "deriv", results: [result("Active trade")], previous: new Map([["silver-bullet", "Confirmed setup"]]) })).toHaveLength(0);
  });

  it("warns about risk-blocked setups as NO TRADE", () => {
    const blocked = result("No trade", { conditions: [{ id: "risk", label: "Your risk rules", role: "risk", required: true, result: "fail", detail: "Daily loss limit reached.", evidence: [] }] as ModelResult["conditions"] });
    const out = detectSetupAlerts({ symbol: "frxEURUSD", label: "EUR/USD", market: "forex", kinds, models: [], decimals: 5, results: [blocked], previous: new Map([["silver-bullet", "Awaiting confirmation"]]) });
    expect(out[0]!.body).toMatch(/^NO TRADE/);
  });

  it("news alerts cover watched currencies within the lead time and predict nothing", () => {
    const ev = [
      { id: "nfp", title: "NFP", currency: "USD", impact: "high", time: 1000 + 20 * 60, timeKnown: true, source: { name: "BLS", url: "" } },
      { id: "boe", title: "BoE", currency: "GBP", impact: "high", time: 1000 + 10 * 60, timeKnown: true, source: { name: "BoE", url: "" } },
      { id: "late", title: "FOMC", currency: "USD", impact: "high", time: 1000 + 90 * 60, timeKnown: true, source: { name: "Fed", url: "" } },
    ] as Parameters<typeof detectNewsAlerts>[0]["events"];
    const out = detectNewsAlerts({ events: ev, currencies: ["EUR", "USD"], now: 1000, leadMinutes: 30, minImpact: "high" });
    expect(out.map((o) => o.dedupeKey)).toEqual(["news:nfp"]);
    expect(out[0]!.title).toMatch(/in 20 min/);
    expect(out[0]!.body).toMatch(/cannot be known in advance/);
  });
});

describe("alert service", () => {
  it("baselines first, then alerts once per event, delivers to enabled channels, skips stale data", async () => {
    const store = createMemoryStore();
    const { f } = fakeFetch(() => new Error("offline"));
    let now = T0;
    const calendar = createCalendarService({ store, fetch: f, now: () => now });
    const sent: string[] = [];
    const ch: AlertChannel = { id: "test", name: "Test", configured: true, hint: "", send: async (n) => void sent.push(n.title) };
    let snap: SymbolSnapshot = { stale: false, analyses: [], bars: {}, results: [] };
    const mk = (detections: Detection[], asOf: number): SymbolSnapshot => ({
      stale: false,
      analyses: [{ engineVersion: "x", timeframe: "15M", params: { atrPeriod: 2 } as Analysis["params"], asOf, barCount: 3, trend: null, lastStructure: null, dealingRange: null, detections, liquidityTargets: { above: null, below: null } } as Analysis],
      bars: { "15M": [{ time: asOf, open: 1, high: 1, low: 1, close: 1 }] },
      results: [],
    });
    const mss: Detection = { id: "mss-1", concept: "mss", direction: "bearish", timeframe: "15M", formedAt: 100, confirmedAt: 400, low: 1.08, high: 1.08, states: [{ state: "confirmed", at: 400 }], evidence: { rule: "", params: {}, bars: [] }, explanation: "Closed below the swing low.", tags: {} };
    const svc = createAlertService({ store, calendar, channels: [ch], actor: () => "me", load: async () => snap, decimalsFor: async () => 5, now: () => now });
    await store.saveSetting("me", "alerts", { ...DEFAULT_ALERT_SETTINGS, enabled: true, channels: ["test"] });

    snap = mk([mss], 400);
    expect((await svc.tick())!.created).toBe(0); // first sight: baseline only
    snap = mk([mss, { ...mss, id: "mss-2", confirmedAt: 500 }], 500);
    expect((await svc.tick())!.created).toBe(1);
    expect(sent).toEqual(["EUR/USD 15M: bearish market structure shift confirmed"]);
    expect((await svc.tick())!.created).toBe(0); // same state, nothing new

    snap = { ...mk([], 600), stale: true };
    expect((await svc.tick())!.skipped[0]!.reason).toMatch(/Feed down/);

    now = Date.parse("2026-12-04T13:10:00Z"); // NFP in 20 minutes
    snap = mk([], 600);
    const run = (await svc.tick())!;
    expect(run.created).toBe(1);
    const list = await store.listNotifications("me", 10);
    expect(list[0]!.kind).toBe("news");
    expect(await store.unreadNotifications("me")).toBe(2);
  });

  it("validates settings", () => {
    expect(validateAlertSettings({ watchlist: ["a", "b", "c", "d", "e", "f"] }, DEFAULT_ALERT_SETTINGS, []).ok).toBe(false);
    expect(validateAlertSettings({ models: ["nope"] }, DEFAULT_ALERT_SETTINGS, ["unicorn"]).ok).toBe(false);
    const ok = validateAlertSettings({ enabled: true, kinds: { fvg: false }, newsLeadMinutes: 60 }, DEFAULT_ALERT_SETTINGS, []);
    expect(ok.ok && ok.settings.kinds.fvg === false && ok.settings.kinds.mss === true && ok.settings.newsLeadMinutes === 60).toBe(true);
  });

  it("telegram channel stays off until configured and posts the stored text", async () => {
    expect(telegramChannel(undefined, undefined).configured).toBe(false);
    const { f, calls } = fakeFetch(() => ({ status: 200, body: "{}" }));
    await telegramChannel("TOKEN", "42", f).send({ id: "1", actor: "me", kind: "mss", severity: "important", title: "T", body: "B", symbol: null, data: {}, createdAt: 0, readAt: null });
    expect(calls[0]!.url).toBe("https://api.telegram.org/botTOKEN/sendMessage");
    expect(JSON.parse(String(calls[0]!.init!.body))).toMatchObject({ chat_id: "42", text: "T\n\nB" });
  });
});

describe("Stage 8 API", () => {
  let server: MockDeriv;
  let provider: DerivClient;
  let app: ReturnType<typeof buildApp>;
  let cookie = "";
  const now = Date.parse("2027-01-15T08:00:30Z");

  beforeAll(async () => {
    server = await startMockDeriv();
    provider = new DerivClient({ url: server.url, now: () => 1_800_000_030_000 });
    const auth: AuthConfig = { adminEmail: "admin@example.com", adminPasswordHash: await hash(PASSWORD, { algorithm: 2 }), sessionSecret: "k".repeat(40) };
    app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", seriesCacheMs: 0, fetch: fakeFetch(() => new Error("offline")).f, now: () => now });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "admin@example.com", password: PASSWORD } });
    cookie = String(login.headers["set-cookie"]).split(";")[0]!;
  });
  afterAll(async () => {
    provider.close();
    await app.close();
    await server.close();
  });

  it("serves the calendar with sources and notes, and refuses it for Deriv", async () => {
    const r = await app.inject({ method: "GET", url: "/calendar?currency=USD&impact=high", headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.events.length).toBeGreaterThan(0);
    expect(b.events.every((e: { currency: string; impact: string }) => e.currency === "USD" && e.impact === "high")).toBe(true);
    expect(b.sources.map((s: { key: string }) => s.key)).toEqual(["central-banks", "bls", "bea", "bls-values"]);
    expect(b.notes.join(" ")).toMatch(/does not predict/);
    const d = await app.inject({ method: "GET", url: "/calendar?market=deriv", headers: { cookie } });
    expect(d.json()).toMatchObject({ applicable: false });
  });

  it("validates and saves blackout rules", async () => {
    expect((await app.inject({ method: "PUT", url: "/calendar/blackout", headers: { cookie }, payload: { high: { minutesBefore: -5, minutesAfter: 10 } } })).statusCode).toBe(400);
    const ok = await app.inject({ method: "PUT", url: "/calendar/blackout", headers: { cookie }, payload: { high: { minutesBefore: 45, minutesAfter: 30 }, medium: null, low: null } });
    expect(ok.json()).toEqual({ high: { minutesBefore: 45, minutesAfter: 30 }, medium: null, low: null });
  });

  it("adds, edits and deletes your own events; a USD event blocks EUR/USD sizing", async () => {
    const bad = await app.inject({ method: "POST", url: "/calendar/events", headers: { cookie }, payload: { title: "x", currency: "XXX", impact: "high", time: now / 1000 } });
    expect(bad.statusCode).toBe(400);
    const add = await app.inject({ method: "POST", url: "/calendar/events", headers: { cookie }, payload: { title: "Fed Chair testimony", currency: "USD", impact: "high", time: now / 1000 + 600, forecast: "n/a" } });
    expect(add.statusCode).toBe(200);
    const id = add.json().id;
    const list = await app.inject({ method: "GET", url: "/calendar", headers: { cookie } });
    const mine = list.json().events.find((e: { id: string }) => e.id === `manual-${id}`);
    expect(mine).toMatchObject({ provenance: "manual", source: { name: "Added by you" } });

    const size = await app.inject({ method: "POST", url: "/risk/size", headers: { cookie }, payload: { symbol: "frxEURUSD", entry: 1.085, stop: 1.083, target: 1.089 } });
    const news = size.json().evaluation.checks.find((c: { id: string }) => c.id === "news");
    expect(news.result).toBe("fail");
    expect(news.detail).toMatch(/Fed Chair testimony/);

    const patched = await app.inject({ method: "PATCH", url: `/calendar/events/${id}`, headers: { cookie }, payload: { actual: "hawkish" } });
    expect(patched.json().actual).toBe("hawkish");
    expect((await app.inject({ method: "DELETE", url: `/calendar/events/${id}`, headers: { cookie } })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: "DELETE", url: `/calendar/events/${id}`, headers: { cookie } })).statusCode).toBe(404);
  });

  it("exposes alert settings, channels and notifications", async () => {
    const s = await app.inject({ method: "GET", url: "/alerts/settings", headers: { cookie } });
    expect(s.json().settings.enabled).toBe(false);
    expect(s.json().kinds).toHaveLength(8);
    expect(s.json().channels.map((c: { id: string }) => c.id)).toEqual(["in-app"]);
    const put = await app.inject({ method: "PUT", url: "/alerts/settings", headers: { cookie }, payload: { enabled: true, watchlist: ["R_75", "frxEURUSD"] } });
    expect(put.json()).toMatchObject({ enabled: true, watchlist: ["R_75", "frxEURUSD"] });
    const run = await app.inject({ method: "POST", url: "/alerts/run", headers: { cookie } });
    expect(run.statusCode).toBe(200);
    expect(run.json().created).toBe(0); // first pass is a baseline
    const n = await app.inject({ method: "GET", url: "/notifications", headers: { cookie } });
    expect(n.json()).toMatchObject({ unread: 0 });
    expect((await app.inject({ method: "POST", url: "/notifications/read", headers: { cookie }, payload: { ids: ["x"] } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/notifications/read", headers: { cookie }, payload: { ids: "all" } })).json()).toEqual({ unread: 0 });
  });
});
