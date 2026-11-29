import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import { MARKET_FEATURES, isMarketKind } from "@ict/core";
import { isSupportedTimeframe, type MarketDataProvider, type Tick } from "@ict/market-data";
import { analyze, keyLevels, multiTimeframe, type Analysis, type Bar } from "@ict/ict-engine";
import { DEFAULT_MODEL_CONFIG, MODELS, toDerivStatus } from "@ict/ict-models";
import { ask, buildFacts, readScreenshot, type Llm } from "@ict/ai-analyst";
import { createSeriesLoader } from "./series";
import { createRiskService, validateProfile } from "./risk-service";
import { SizingError } from "@ict/risk";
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
  /** AI analyst model; null = engine summary only. */
  llm?: Llm | null;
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
  const risk = createRiskService(deps.store, loadSeries, now);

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
    stage: 7,
    ai: deps.llm ? "configured" : "not_configured",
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

  const MTF_TFS = ["M", "W", "D", "4H", "1H", "15M", "5M", "1M"];

  /** Loads every timeframe once (cached) and builds the top-down view. */
  async function computeMtf(symbol: string, market: "forex" | "deriv") {
    const keys = await keyLevelsFor(symbol, market, "key");
    const analyses: Analysis[] = [];
    const bars: Record<string, Bar[]> = {};
    const missing: Array<{ timeframe: string; error: unknown }> = [];
    let stale = false;
    for (const tf of MTF_TFS) {
      const r = await loadSeries(symbol, tf, tf === "M" ? 60 : tf === "W" ? 104 : 300);
      if (!r.ok) {
        missing.push({ timeframe: tf, error: r.body.error });
        continue;
      }
      if (r.data.provenance === "stale") stale = true;
      bars[tf] = r.data.candles.filter((c) => c.complete);
      analyses.push(analyze({ bars: bars[tf]!, timeframe: tf, keyLevels: keys.levels }));
    }
    return { analyses, bars, missing, stale, mtf: analyses.length ? multiTimeframe(analyses) : null };
  }

  app.get<{ Querystring: { symbol?: string; market?: string } }>("/analysis/mtf", async (req, reply) => {
    const { symbol } = req.query;
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    const market = marketOf(symbol, req.query.market);
    const r = await computeMtf(symbol, market);
    if (!r.mtf) return reply.code(503).send({ error: "No timeframe could be loaded.", missing: r.missing });
    return {
      symbol,
      market,
      mtf: r.mtf,
      perTimeframe: r.analyses.map((a) => ({ timeframe: a.timeframe, asOf: a.asOf, trend: a.trend, dealingRange: a.dealingRange, liquidityTargets: a.liquidityTargets })),
      missing: r.missing,
      stale: r.stale,
    };
  });

  // ---------- ICT models ----------

  app.get("/models", async () =>
    MODELS.map(({ evaluate: _e, ...def }) => ({ ...def, defaults: DEFAULT_MODEL_CONFIG })),
  );

  async function evaluateSetups(symbol: string, market: "forex" | "deriv", actor: string) {
    const r = await computeMtf(symbol, market);
    const byTf = (tf: string) => r.analyses.find((a) => a.timeframe === tf) ?? null;
    const m5 = byTf("5M");
    if (!m5 || !r.bars["5M"]) return { ok: false as const, r };
    const context = byTf("1H");
    const results = MODELS.map((m) => {
      const useM15 = m.entryTimeframe === "15M" && byTf("15M") && r.bars["15M"];
      const entry = useM15 ? byTf("15M")! : m5;
      const entryBars = useM15 ? r.bars["15M"]! : r.bars["5M"]!;
      const res = m.evaluate({ market, entry, entryBars, context, mtf: r.mtf });
      return res;
    });
    const gated = (await risk.gate(actor, results, market, symbol)).map((res) => (market === "deriv" ? { ...res, derivStatus: toDerivStatus(res.status) } : res));
    return { ok: true as const, r, m5, results: gated };
  }

  app.get<{ Querystring: { symbol?: string; market?: string } }>("/setups", async (req, reply) => {
    const { symbol } = req.query;
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    const market = marketOf(symbol, req.query.market);
    const e = await evaluateSetups(symbol, market, req.user!.email);
    if (!e.ok) return reply.code(503).send({ error: "5-minute data unavailable, so no model can be evaluated.", missing: e.r.missing });
    return { symbol, market, asOf: e.m5.asOf, stale: e.r.stale, missing: e.r.missing, results: e.results };
  });

  // ---------- AI analyst ----------

  const aiLimiter = new LoginLimiter(20, 10 * 60 * 1000);

  app.get("/ai/status", async () => ({ configured: !!deps.llm, model: deps.llm?.name ?? null }));

  app.post<{ Body: { symbol?: unknown; question?: unknown; history?: unknown } }>("/ai/ask", async (req, reply) => {
    const { symbol, question } = req.body ?? {};
    if (typeof symbol !== "string" || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    if (typeof question !== "string" || !question.trim() || question.length > 1000) return reply.code(400).send({ error: "Ask a question of up to 1,000 characters." });
    if (!aiLimiter.allow(req.user!.email)) return reply.code(429).send({ error: "Too many AI questions. Try again in a few minutes." });
    const history = Array.isArray(req.body.history)
      ? (req.body.history as Array<{ role?: unknown; text?: unknown }>).filter((h) => (h.role === "user" || h.role === "assistant") && typeof h.text === "string").map((h) => ({ role: h.role as "user" | "assistant", text: String(h.text).slice(0, 2000) })).slice(-6)
      : [];
    const market = marketOf(symbol);
    const e = await evaluateSetups(symbol, market, req.user!.email);
    if (!e.ok) return reply.code(503).send({ error: "Market data unavailable, so the analyst has nothing verified to work from.", missing: e.r.missing });
    const inst = (await deps.store.listInstruments(market)).find((i) => i.apiSymbol === symbol);
    const sheet = buildFacts({
      symbol,
      instrument: inst?.name ?? symbol,
      market,
      decimals: inst?.decimals ?? 5,
      mtf: e.r.mtf,
      analyses: e.r.analyses.filter((a) => ["D", "4H", "1H", "15M", "5M"].includes(a.timeframe)),
      lastClose: e.r.bars["5M"]!.at(-1)?.close ?? null,
      setups: e.results,
    });
    let answer;
    try {
      answer = await ask(sheet, question.trim(), deps.llm ?? null, history);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      answer = { ...(await ask(sheet, question, null)), warnings: [`The AI service failed (${msg}). Showing the automatic engine summary instead.`] };
    }
    await deps.store
      .saveAiMessage({ actor: req.user!.email, kind: "ask", symbol, question, answer: answer.answer, source: answer.source, model: answer.model, noTrade: answer.noTrade, warnings: answer.warnings, citedFacts: answer.citedFacts.map((f) => f.id) })
      .catch(() => undefined);
    return { ...answer, asOf: sheet.asOf, stale: e.r.stale, provenance: answer.source === "ai" ? "engine-facts+ai" : "engine-facts" };
  });

  app.post<{ Body: { imageBase64?: unknown; mediaType?: unknown; note?: unknown } }>("/ai/screenshot", { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    if (!deps.llm) return reply.code(503).send({ error: "Screenshot analysis needs the AI analyst (ANTHROPIC_API_KEY is not set)." });
    const { imageBase64, mediaType, note } = req.body ?? {};
    const types = ["image/png", "image/jpeg", "image/webp", "image/gif"];
    if (typeof imageBase64 !== "string" || !/^[A-Za-z0-9+/=]+$/.test(imageBase64.slice(0, 200)) || imageBase64.length > 7 * 1024 * 1024) return reply.code(400).send({ error: "Upload a PNG, JPEG, WebP or GIF under 5 MB." });
    if (typeof mediaType !== "string" || !types.includes(mediaType)) return reply.code(400).send({ error: "Unsupported image type." });
    if (!aiLimiter.allow(req.user!.email)) return reply.code(429).send({ error: "Too many AI requests. Try again in a few minutes." });
    try {
      const reading = await readScreenshot({ base64: imageBase64, mediaType: mediaType as "image/png" }, typeof note === "string" ? note.slice(0, 500) : "", deps.llm);
      await deps.store
        .saveAiMessage({ actor: req.user!.email, kind: "screenshot", symbol: null, question: typeof note === "string" ? note : "", answer: JSON.stringify(reading), source: "ai", model: reading.model, noTrade: null, warnings: reading.caveats, citedFacts: [] })
        .catch(() => undefined);
      return reading;
    } catch (err) {
      return reply.code(502).send({ error: `Screenshot analysis failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  });

  // ---------- risk management ----------

  const numOr = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));
  const riskError = (reply: FastifyReply, e: unknown) => {
    if (e instanceof SizingError) return reply.code(e.code === "missing_rate" ? 503 : 422).send({ error: e.message, code: e.code });
    throw e;
  };

  app.get("/risk/profile", async (req) => risk.getProfile(req.user!.email));

  app.put<{ Body: Record<string, unknown> }>("/risk/profile", async (req, reply) => {
    const current = await risk.getProfile(req.user!.email);
    const v = validateProfile(req.body ?? {}, current);
    if (!v.ok) return reply.code(400).send({ error: v.error });
    await deps.store.saveRiskProfile(req.user!.email, v.profile as unknown as Record<string, unknown>);
    await deps.store.audit(req.user!.email, "risk_profile_updated", v.profile as unknown as Record<string, unknown>);
    return v.profile;
  });

  app.get("/risk/status", async (req) => risk.status(req.user!.email));

  app.post<{ Body: { symbol?: unknown; entry?: unknown; stop?: unknown; target?: unknown; riskPct?: unknown } }>("/risk/size", async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.symbol !== "string" || !SYMBOL_RE.test(b.symbol)) return reply.code(400).send({ error: "symbol is required" });
    const entry = Number(b.entry);
    const stop = Number(b.stop);
    if (!(entry > 0) || !(stop > 0) || entry === stop) return reply.code(400).send({ error: "entry and stop must be positive and different" });
    try {
      return await risk.sizeAndCheck(req.user!.email, { apiSymbol: b.symbol, entry, stop, target: numOr(b.target) ?? null, riskPct: numOr(b.riskPct) });
    } catch (e) {
      return riskError(reply, e);
    }
  });

  app.get("/trades", async (req) => risk.status(req.user!.email).then((s) => ({ open: s.open, recent: s.recent })));

  app.post<{ Body: Record<string, unknown> }>("/trades", async (req, reply) => {
    const b = req.body ?? {};
    const lots = Number(b.lots);
    const entry = Number(b.entry);
    const stop = Number(b.stop);
    if (typeof b.symbol !== "string" || !SYMBOL_RE.test(b.symbol)) return reply.code(400).send({ error: "symbol is required" });
    if (b.direction !== "long" && b.direction !== "short") return reply.code(400).send({ error: "direction must be long or short" });
    if (!(lots > 0) || lots > 100 || !(entry > 0) || !(stop > 0) || entry === stop) return reply.code(400).send({ error: "lots, entry and stop are required" });
    if ((b.direction === "long") !== entry > stop) return reply.code(400).send({ error: "The stop must be below the entry for a long and above it for a short." });
    try {
      const t = await risk.logTrade(req.user!.email, { apiSymbol: b.symbol, direction: b.direction, lots, entry, stop, target: numOr(b.target) ?? null, modelId: typeof b.modelId === "string" ? b.modelId : null, notes: typeof b.notes === "string" ? b.notes.slice(0, 2000) : "" });
      await deps.store.audit(req.user!.email, "trade_logged", { id: t.id, symbol: t.symbol });
      return t;
    } catch (e) {
      return riskError(reply, e);
    }
  });

  app.post<{ Params: { id: string }; Body: { exit?: unknown } }>("/trades/:id/close", async (req, reply) => {
    const exit = Number(req.body?.exit);
    if (!(exit > 0)) return reply.code(400).send({ error: "exit price is required" });
    try {
      const t = await risk.closeTrade(req.user!.email, req.params.id, exit);
      if (!t) return reply.code(404).send({ error: "Open trade not found" });
      await deps.store.audit(req.user!.email, "trade_closed", { id: t.id, pnl: t.pnl });
      return t;
    } catch (e) {
      return riskError(reply, e);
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
