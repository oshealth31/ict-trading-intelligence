import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import { MARKET_FEATURES, isMarketKind } from "@ict/core";
import { isSupportedTimeframe, type MarketDataProvider, type Tick } from "@ict/market-data";
import { analyze, keyLevels, multiTimeframe } from "@ict/ict-engine";
import { createSeriesLoader } from "./series";
import { LoginLimiter, SESSION_COOKIE, SESSION_HOURS, checkCredentials, issueSession, readSession, type AuthConfig } from "./auth";
import type { Store } from "./db";

export interface AppDeps {
  provider: MarketDataProvider;
  store: Store;
  auth: AuthConfig | null;
  storeKind: "postgres" | "memory";
  secureCookies?: boolean;
  now?: () => number;
  /** Re-discover instruments when the stored list is older than this. */
  instrumentsMaxAgeMs?: number;
  sseHeartbeatMs?: number;
  /** Short cache for candle loads (0 disables). */
  seriesCacheMs?: number;
}

declare module "fastify" {
  interface FastifyRequest {
    user: { email: string; role: string } | null;
  }
}

const PUBLIC_ROUTES = new Set(["/health", "/auth/login", "/auth/logout"]);
const SYMBOL_RE = /^\w{2,30}$/;

/**
 * API for Stage 3. Every price it returns is labelled with where it came
 * from: "historical" / "aggregated" straight from the provider, or "stale"
 * when the feed is down and stored bars are served instead. When neither
 * exists it returns 503 rather than inventing data.
 */
export function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: false, trustProxy: true });
  const now = deps.now ?? (() => Date.now());
  const limiter = new LoginLimiter();
  let instrumentsRefreshedAt = 0;
  const loadSeries = createSeriesLoader(deps.provider, deps.store, { cacheMs: deps.seriesCacheMs ?? 20_000 });

  app.register(cookie);
  app.decorateRequest("user", null);

  app.addHook("preHandler", async (req, reply) => {
    const path = req.routeOptions.url ?? req.url;
    if (PUBLIC_ROUTES.has(path)) return;
    if (!deps.auth) return reply.code(503).send({ error: "Sign-in is not configured on the server (ADMIN_EMAIL, ADMIN_PASSWORD_HASH, SESSION_SECRET)." });
    req.user = await readSession(deps.auth, req.cookies[SESSION_COOKIE]);
    if (!req.user) return reply.code(401).send({ error: "Not signed in" });
  });

  // ---------- auth ----------

  app.post<{ Body: { email?: unknown; password?: unknown } }>("/auth/login", async (req, reply) => {
    if (!deps.auth) return reply.code(503).send({ error: "Sign-in is not configured on the server." });
    const { email, password } = req.body ?? {};
    if (typeof email !== "string" || typeof password !== "string" || email.length > 254 || password.length > 512) {
      return reply.code(400).send({ error: "Email and password are required." });
    }
    const k = req.ip;
    if (!limiter.allow(k)) {
      await deps.store.audit(email, "login_rate_limited", { ip: req.ip });
      return reply.code(429).send({ error: "Too many attempts. Try again in 15 minutes." });
    }
    const ok = await checkCredentials(deps.auth, email, password);
    await deps.store.audit(email.toLowerCase(), ok ? "login" : "login_failed", { ip: req.ip });
    if (!ok) return reply.code(401).send({ error: "Email or password is incorrect." });
    limiter.reset(k);
    const token = await issueSession(deps.auth, deps.auth.adminEmail);
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: deps.secureCookies ?? false,
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_HOURS * 3600,
    });
    return { email: deps.auth.adminEmail, role: "admin" };
  });

  app.post("/auth/logout", async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/auth/me", async (req) => req.user);

  // ---------- status ----------

  app.get("/health", async () => ({
    status: "ok",
    stage: 4,
    mode: "analysis-only",
    feed: deps.provider.status(),
    storage: deps.storeKind,
    auth: deps.auth ? "configured" : "not_configured",
  }));

  app.get("/status", async () => ({ feed: deps.provider.status(), storage: deps.storeKind }));

  app.get<{ Params: { market: string } }>("/markets/:market/features", async (req, reply) => {
    const { market } = req.params;
    if (!isMarketKind(market)) return reply.code(400).send({ error: "market must be 'forex' or 'deriv'" });
    return MARKET_FEATURES[market];
  });

  // ---------- instruments ----------

  app.get<{ Querystring: { market?: string; refresh?: string } }>("/instruments", async (req, reply) => {
    const market = req.query.market;
    if (market !== undefined && !isMarketKind(market)) return reply.code(400).send({ error: "market must be 'forex' or 'deriv'" });
    const maxAge = deps.instrumentsMaxAgeMs ?? 6 * 3600 * 1000;
    const stale = now() - instrumentsRefreshedAt > maxAge;
    let refreshError: string | null = null;
    if (stale || req.query.refresh === "1") {
      try {
        const list = await deps.provider.discoverInstruments();
        await deps.store.upsertInstruments(list);
        instrumentsRefreshedAt = now();
      } catch (e) {
        refreshError = e instanceof Error ? e.message : String(e);
      }
    }
    const instruments = await deps.store.listInstruments(market);
    if (!instruments.length) {
      return reply.code(503).send({ error: "No instrument list available: the Deriv feed could not be reached and nothing is stored yet.", detail: refreshError });
    }
    return {
      instruments,
      source: refreshError ? "stored" : "provider",
      refreshedAt: instrumentsRefreshedAt ? new Date(instrumentsRefreshedAt).toISOString() : null,
      warning: refreshError ? `Showing the last stored list. Refresh failed: ${refreshError}` : null,
    };
  });

  // ---------- candles & ticks ----------

  app.get<{ Querystring: { symbol?: string; tf?: string; count?: string } }>("/candles", async (req, reply) => {
    const { symbol, tf = "1H" } = req.query;
    const count = Math.min(5000, Math.max(1, Number(req.query.count ?? 300) || 300));
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required (provider symbol, e.g. frxEURUSD)" });
    if (!isSupportedTimeframe(tf)) return reply.code(400).send({ error: `Unsupported timeframe ${tf}` });
    const r = await loadSeries(symbol, tf, count);
    if (!r.ok) return reply.code(r.status).send(r.body);
    return r.data;
  });

  // ---------- ICT analysis ----------

  /** Key levels need intraday bars with exact day boundaries: built from 1H. */
  async function keyLevelsFor(symbol: string, market: "forex" | "deriv", tf: string) {
    const r = await loadSeries(symbol, "1H", 24 * 21);
    if (!r.ok) return { levels: [], note: "Key levels unavailable (no 1H data)." };
    const closed = r.data.candles.filter((c) => c.complete);
    return { levels: keyLevels(closed, market === "forex" ? "forex-ny-17" : "utc", 3600, tf), note: null };
  }

  function marketOf(symbol: string, market?: string): "forex" | "deriv" {
    if (market === "forex" || market === "deriv") return market;
    return symbol.startsWith("frx") ? "forex" : "deriv";
  }

  app.get<{ Querystring: { symbol?: string; tf?: string; count?: string; market?: string } }>("/analysis", async (req, reply) => {
    const { symbol, tf = "1H" } = req.query;
    const count = Math.min(2000, Math.max(50, Number(req.query.count ?? 300) || 300));
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    if (!isSupportedTimeframe(tf)) return reply.code(400).send({ error: `Unsupported timeframe ${tf}` });
    const market = marketOf(symbol, req.query.market);
    const r = await loadSeries(symbol, tf, count);
    if (!r.ok) return reply.code(r.status).send(r.body);
    // Only closed bars are analysed; the forming bar is shown but never used.
    const closed = r.data.candles.filter((c) => c.complete);
    const keys = await keyLevelsFor(symbol, market, tf);
    const analysis = analyze({ bars: closed, timeframe: tf, keyLevels: keys.levels });
    return { series: r.data, analysis, market, notes: [keys.note, market === "deriv" ? "Synthetic index: liquidity levels are chart-based, not verified orders; no Forex sessions apply." : null].filter(Boolean) };
  });

  app.get<{ Querystring: { symbol?: string; market?: string } }>("/analysis/mtf", async (req, reply) => {
    const { symbol } = req.query;
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    const market = marketOf(symbol, req.query.market);
    const tfs = ["M", "W", "D", "4H", "1H", "15M", "5M", "1M"];
    const keys = await keyLevelsFor(symbol, market, "key");
    const results = [];
    const missing: Array<{ timeframe: string; error: unknown }> = [];
    let stale = false;
    for (const tf of tfs) {
      const r = await loadSeries(symbol, tf, tf === "M" ? 60 : tf === "W" ? 104 : 300);
      if (!r.ok) {
        missing.push({ timeframe: tf, error: r.body.error });
        continue;
      }
      if (r.data.provenance === "stale") stale = true;
      results.push(analyze({ bars: r.data.candles.filter((c) => c.complete), timeframe: tf, keyLevels: keys.levels }));
    }
    if (!results.length) return reply.code(503).send({ error: "No timeframe could be loaded.", missing });
    const mtf = multiTimeframe(results);
    return {
      symbol,
      market,
      mtf,
      perTimeframe: results.map((a) => ({ timeframe: a.timeframe, asOf: a.asOf, trend: a.trend, dealingRange: a.dealingRange, liquidityTargets: a.liquidityTargets })),
      missing,
      stale,
    };
  });

  app.get<{ Querystring: { symbol?: string; count?: string } }>("/ticks", async (req, reply) => {
    const { symbol } = req.query;
    if (!symbol || !/^\w{2,30}$/.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    const count = Math.min(5000, Math.max(1, Number(req.query.count ?? 500) || 500));
    try {
      return { symbol, provenance: "ticks", ticks: await deps.provider.getTicks(symbol, { count }) };
    } catch (e) {
      return reply.code(503).send({ error: "Tick data unavailable.", detail: e instanceof Error ? e.message : String(e), provenance: "unavailable" });
    }
  });

  // ---------- live stream (Server-Sent Events) ----------

  app.get<{ Querystring: { symbols?: string } }>("/stream", async (req: FastifyRequest<{ Querystring: { symbols?: string } }>, reply: FastifyReply) => {
    const symbols = (req.query.symbols ?? "").split(",").map((s) => s.trim()).filter((s) => /^\w{2,30}$/.test(s)).slice(0, 20);
    if (!symbols.length) return reply.code(400).send({ error: "symbols is required" });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("status", deps.provider.status());
    const offs = symbols.map((s) => deps.provider.subscribeTicks(s, (t: Tick) => send("tick", t)));
    const offStatus = deps.provider.onStatus((s) => send("status", s));
    const hb = setInterval(() => res.write(": heartbeat\n\n"), deps.sseHeartbeatMs ?? 15000);
    req.raw.on("close", () => {
      clearInterval(hb);
      offStatus();
      for (const off of offs) off();
    });
  });

  return app;
}
