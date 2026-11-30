import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import { DERIV_FAMILY_PROFILES, FOREX_INSTRUMENTS, MARKET_FEATURES, isMarketKind, pipSize } from "@ict/core";
import { describeHours, diffCatalogue, ticksToCandles, forexSymbolFromApi, isOpenAt, isSupportedTimeframe, isTickTimeframe, ProviderError, TICK_TIMEFRAMES, type CatalogueChanges, type CandleSeries, type TradingHours, type MarketDataProvider, type Tick } from "@ict/market-data";
import { analyze, ENGINE_VERSION, keyLevels, multiTimeframe, syntheticEngineParams, type Analysis, type Bar } from "@ict/ict-engine";
import { BACKTEST_ENGINE_VERSION, validateConcepts, type ConceptValidation } from "@ict/backtest";
import { DEFAULT_MODEL_CONFIG, MODELS, stopBufferNote, strategiesFor, syntheticModelConfig, toDerivStatus, type ModelResult } from "@ict/ict-models";
import { ask, buildFacts, readScreenshot, type Llm } from "@ict/ai-analyst";
import { createSeriesLoader } from "./series";
import { createRiskService, validateProfile } from "./risk-service";
import { createCalendarService, validateBlackout } from "./calendar-service";
import { activeWindow, filterEvents, newsWindows, nextWindow, type Impact } from "@ict/calendar";
import { DEFAULT_DASHBOARD_WATCHLIST, MAX_PER_MARKET, headline, mapLimit, summariseDeriv, summariseForex, validateDashboardWatchlist, type DashboardWatchlist, type DerivWatchItem, type EvaluatedResult, type ForexWatchItem } from "./dashboard";
import { createAlertService, validateAlertSettings } from "./alerts/service";
import { ALERT_KINDS, ALERT_LABELS } from "./alerts/detect";
import { inAppChannel, type AlertChannel } from "./alerts/channels";
import { SizingError } from "@ict/risk";
import { createBacktestService, MAX_BARS, MIN_BARS } from "./backtest-service";
import { EMOTIONS, MISTAKES, journalStats, validateJournal } from "./journal";
import { validateDrawings } from "./drawings";
import { hash as argonHash } from "@node-rs/argon2";
import { LoginLimiter, SESSION_COOKIE, SESSION_HOURS, checkCredentials, issueSession, passwordProblem, readSession, type AuthConfig } from "./auth";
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
  /** Used for the official calendar files (injectable for tests). */
  fetch?: typeof fetch;
  /** Alert delivery channels besides in-app. */
  channels?: AlertChannel[];
  /** Start the background alert watcher (server only; tests call /alerts/run). */
  startWatcher?: boolean;
  alertsIntervalMs?: number;
  /** Structured request logging (production). */
  log?: boolean;
  /** Contact address added to the User-Agent for official data sites. */
  contactEmail?: string;
  /** Trusted proxy addresses (see trustProxy). */
  trustProxy?: string;
  /** Requests per minute per client before 429 (all routes). */
  requestsPerMinute?: number;
  /** Pause between tick-history requests in tick backtests (ms; tests use 0). */
  tickPageDelayMs?: number;
  /** Start-up check also runs two real 1-day tick backtests (server only, never in tests). */
  selfCheckTickBacktests?: boolean;
  /** Pause before retrying a dashboard symbol whose timeframes did not all load (tests use 0). */
  dashboardRetryMs?: number;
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
  const app = Fastify({
    // Production logs omit cookies and auth headers.
    logger: deps.log ? { level: "info", redact: ["req.headers.cookie", "req.headers.authorization", 'res.headers["set-cookie"]'] } : false,
    // Only the local web app is a trusted proxy: the client address is the last
    // X-Forwarded-For entry (added by Render's edge), and anything a client puts
    // before it is ignored. Never "trust all": clients could fake their address.
    trustProxy: deps.trustProxy ?? "loopback",
  });
  const now = deps.now ?? (() => Date.now());
  const limiter = new LoginLimiter();
  let instrumentsRefreshedAt = 0;
  let familyCache: { at: number; map: Map<string, string | null> } | null = null;
  const CATALOGUE_KEY = "deriv:catalogue-changes";

  /**
   * Trading hours from the public trading_times call, fetched once per UTC
   * day and kept in the store so a restart does not need the feed. If they
   * cannot be had, callers get null and fall back to plain gap reporting.
   */
  const HOURS_KEY = "deriv:trading-hours";
  let hours: { day: string; data: TradingHours } | null = null;
  const tradingHours = async (): Promise<TradingHours | null> => {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (hours?.day === day) return hours.data;
    try {
      const data = await deps.provider.getTradingHours();
      if (Object.keys(data).length) {
        hours = { day, data };
        await deps.store.saveCache(HOURS_KEY, JSON.stringify(hours), now()).catch(() => undefined);
        return data;
      }
    } catch {
      /* fall through to the stored copy */
    }
    const cached = await deps.store.getCache(HOURS_KEY).catch(() => null);
    if (cached) {
      try {
        const parsed = JSON.parse(cached.value) as { day: string; data: TradingHours };
        if (parsed.day === day) hours = parsed;
        return parsed.data;
      } catch {
        return null;
      }
    }
    return null;
  };
  const openCheck = async (symbol: string) => {
    const h = await tradingHours();
    if (!h || !h[symbol]) return undefined;
    return (epoch: number) => isOpenAt(h, symbol, epoch) !== false;
  };

  /** Bars built from ticks are costly (up to 10 history requests): cached briefly. */
  const tickCandleCache = new Map<string, { at: number; data: CandleSeries }>();
  type TickSeriesResult =
    | { ok: true; data: CandleSeries & { provenance: "aggregated"; source: "provider"; warning: string | null } }
    | { ok: false; status: number; body: { error: string } };
  /** Tick bars and seconds bars, shaped like any other series for the screens. */
  const loadTickSeries = async (symbol: string, tf: string, count: number): Promise<TickSeriesResult> => {
    const key = `${symbol}|${tf}|${count}`;
    const hit = tickCandleCache.get(key);
    let series: CandleSeries;
    if (hit && now() - hit.at < 5000) series = hit.data;
    else {
      try {
        series = await deps.provider.getTickCandles(symbol, tf, { count, isOpen: await openCheck(symbol) });
      } catch (e) {
        const bad = e instanceof ProviderError && /invalid|bad_timeframe/i.test(`${e.code} ${e.message}`);
        return { ok: false, status: bad ? 400 : 503, body: { error: bad ? (e as Error).message : "Tick history is unavailable right now. Nothing is shown rather than estimated." } };
      }
      tickCandleCache.set(key, { at: now(), data: series });
      if (tickCandleCache.size > 200) tickCandleCache.delete(tickCandleCache.keys().next().value!);
    }
    const gaps = series.tickReport?.gaps ?? [];
    const missing = gaps.filter((g) => g.reason === "missing");
    const warning = missing.length ? `${missing.length} stretch${missing.length > 1 ? "es" : ""} with no ticks in this window (longest ${Math.max(...missing.map((g) => g.seconds))}s). No bars are drawn there; nothing is filled in.` : null;
    return { ok: true, data: { ...series, provenance: "aggregated", source: "provider", warning } };
  };
  /**
   * One discovery run: fetch active_symbols, record what changed since the
   * last stored list (nothing on the very first run: that is the baseline),
   * then store. Instruments that disappear are kept and marked unlisted.
   */
  const refreshInstruments = async () => {
    const before = await deps.store.listInstruments();
    const list = await deps.provider.discoverInstruments();
    if (!list.length) throw new Error("Deriv returned an empty instrument list; keeping the stored one.");
    const changes = diffCatalogue(before, list);
    const changed = changes.added.length + changes.removed.length + changes.suspended.length + changes.resumed.length > 0;
    if (before.length && changed) await deps.store.saveCache(CATALOGUE_KEY, JSON.stringify(changes), now());
    await deps.store.upsertInstruments(list);
    instrumentsRefreshedAt = now();
    familyCache = null;
    return { list, changes: before.length ? changes : null };
  };
  const loadSeries = createSeriesLoader(deps.provider, deps.store, { cacheMs: deps.seriesCacheMs ?? 20_000 });
  const calendar = createCalendarService({ store: deps.store, now, ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.contactEmail ? { contactEmail: deps.contactEmail } : {}) });
  const risk = createRiskService(deps.store, loadSeries, now, (actor) => calendar.newsContext(actor), { provider: deps.provider, familyOf: (s) => familyOfSymbol(s) });
  const channels = [inAppChannel, ...(deps.channels ?? [])];
  const alerts = createAlertService({
    store: deps.store,
    calendar,
    channels,
    now,
    intervalMs: deps.alertsIntervalMs ?? 120_000,
    actor: () => deps.auth?.adminEmail ?? null,
    decimalsFor: async (symbol) => (await deps.store.listInstruments()).find((i) => i.apiSymbol === symbol)?.decimals ?? 5,
    load: async (symbol, market, actor) => {
      const e = await evaluateSetups(symbol, market, actor);
      if (!e.ok) return null;
      return { stale: e.r.stale, analyses: e.r.analyses, bars: e.r.bars, results: e.results };
    },
  });
  if (deps.startWatcher) alerts.start();
  const backtests = createBacktestService({
    store: deps.store,
    provider: deps.provider,
    now,
    tickPageDelayMs: deps.tickPageDelayMs,
    // Deriv's live contract terms (Stage F), for contracts simulated on ticks (Stage G).
    terms: async (symbol, type) => {
      const t = await risk.syntheticTerms(symbol, type, "USD");
      return { multipliers: t.spec.multipliers, commissionRate: t.commissionRate, stopOutFraction: t.stopOutFraction };
    },
  });
  app.addHook("onClose", async () => alerts.stop());

  app.register(cookie);
  app.decorateRequest("user", null);

  // Errors: details for client mistakes (4xx), a generic message for server faults.
  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown }, req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    if (status >= 500) req.log.error({ err }, "request failed");
    return reply.code(status).send({ error: status >= 500 ? "Something went wrong on the server. Try again." : err.message });
  });

  // A light per-client request limit across all routes.
  const rpm = deps.requestsPerMinute ?? 600;
  const hits = new Map<string, { n: number; reset: number }>();
  app.addHook("onRequest", async (req, reply) => {
    const t = now();
    const e = hits.get(req.ip);
    if (!e || e.reset <= t) {
      if (hits.size > 5000) hits.clear();
      hits.set(req.ip, { n: 1, reset: t + 60_000 });
      return;
    }
    if (++e.n > rpm) return reply.code(429).send({ error: "Too many requests. Slow down for a minute." });
  });

  // Password changed in the app (cached; this API runs as a single instance).
  let creds: { passwordHash: string; sessionVersion: number } | null | undefined;
  const getCreds = async () => {
    if (creds === undefined && deps.auth) creds = await deps.store.getCredentials(deps.auth.adminEmail);
    return creds ?? null;
  };

  app.addHook("preHandler", async (req, reply) => {
    const path = req.routeOptions.url ?? req.url;
    if (PUBLIC_ROUTES.has(path)) return;
    if (!deps.auth) return reply.code(503).send({ error: "Sign-in is not configured on the server (ADMIN_EMAIL, ADMIN_PASSWORD_HASH, SESSION_SECRET)." });
    const session = await readSession(deps.auth, req.cookies[SESSION_COOKIE]);
    // Sessions issued before the last password change are no longer valid.
    if (session && session.sv !== ((await getCreds())?.sessionVersion ?? 1)) return reply.code(401).send({ error: "Signed out because the password was changed. Sign in again." });
    req.user = session ? { email: session.email, role: session.role } : null;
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
    const stored = await getCreds();
    const ok = await checkCredentials(deps.auth, email, password, stored?.passwordHash);
    await deps.store.audit(email.toLowerCase(), ok ? "login" : "login_failed", { ip: req.ip });
    if (!ok) return reply.code(401).send({ error: "Email or password is incorrect." });
    limiter.reset(k);
    const token = await issueSession(deps.auth, deps.auth.adminEmail, stored?.sessionVersion ?? 1);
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

  const pwLimiter = new LoginLimiter(5, 15 * 60 * 1000);

  app.post<{ Body: { current?: unknown; next?: unknown } }>("/auth/password", async (req, reply) => {
    const auth = deps.auth!;
    const { current, next } = req.body ?? {};
    if (typeof current !== "string" || typeof next !== "string") return reply.code(400).send({ error: "Current and new password are required." });
    if (!pwLimiter.allow(req.user!.email)) return reply.code(429).send({ error: "Too many attempts. Try again in 15 minutes." });
    const stored = await getCreds();
    if (!(await checkCredentials(auth, auth.adminEmail, current, stored?.passwordHash))) {
      await deps.store.audit(req.user!.email, "password_change_failed", { ip: req.ip });
      return reply.code(400).send({ error: "The current password is not correct." });
    }
    const problem = passwordProblem(next);
    if (problem) return reply.code(400).send({ error: problem });
    if (next === current) return reply.code(400).send({ error: "Choose a password different from the current one." });
    const version = (stored?.sessionVersion ?? 1) + 1;
    const passwordHash = await argonHash(next, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await deps.store.saveCredentials(auth.adminEmail, passwordHash, version);
    creds = { passwordHash, sessionVersion: version };
    pwLimiter.reset(req.user!.email);
    await deps.store.audit(req.user!.email, "password_changed", { ip: req.ip });
    // Keep this browser signed in; every other session is now invalid.
    reply.setCookie(SESSION_COOKIE, await issueSession(auth, auth.adminEmail, version), { httpOnly: true, secure: deps.secureCookies ?? false, sameSite: "lax", path: "/", maxAge: SESSION_HOURS * 3600 });
    return { ok: true };
  });

  // ---------- status ----------

  app.get("/health", async () => ({
    status: "ok",
    stage: 10,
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

  app.get<{ Querystring: { market?: string; refresh?: string; all?: string } }>("/instruments", async (req, reply) => {
    const market = req.query.market;
    if (market !== undefined && !isMarketKind(market)) return reply.code(400).send({ error: "market must be 'forex' or 'deriv'" });
    const maxAge = deps.instrumentsMaxAgeMs ?? 6 * 3600 * 1000;
    const stale = now() - instrumentsRefreshedAt > maxAge;
    let refreshError: string | null = null;
    if (stale || req.query.refresh === "1") {
      try {
        await refreshInstruments();
      } catch (e) {
        refreshError = e instanceof Error ? e.message : String(e);
      }
    }
    const stored = await deps.store.listInstruments(market);
    const instruments = req.query.all === "1" ? stored : stored.filter((i) => i.listed !== false);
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

  /**
   * The synthetic catalogue grouped by family, straight from the last
   * active_symbols run. Nothing here is assumed: families with no
   * instruments on this feed are reported as such.
   */
  app.get("/instruments/catalogue", async (_req, reply) => {
    const all = await deps.store.listInstruments("deriv");
    if (!all.length) return reply.code(503).send({ error: "No synthetic list stored yet: the Deriv feed has not been reached." });
    const listed = all.filter((i) => i.listed !== false);
    const h = await tradingHours();
    const nowSec = Math.floor(now() / 1000);
    const hoursOf = (s: string) => (h?.[s] ? { hours: describeHours(h[s]!), openNow: isOpenAt(h, s, nowSec) } : { hours: null, openNow: null });
    const families = DERIV_FAMILY_PROFILES.map((p) => {
      const items = listed.filter((i) => i.family === p.family);
      return {
        family: p.family,
        label: p.label,
        cautions: p.cautions,
        count: items.length,
        open: items.filter((i) => i.isOpen && !i.isSuspended).length,
        suspended: items.filter((i) => i.isSuspended).length,
        instruments: items.map((i) => ({ apiSymbol: i.apiSymbol, name: i.name, decimals: i.decimals, isOpen: i.isOpen, isSuspended: i.isSuspended, submarket: i.rawSubmarket, firstSeenAt: i.firstSeenAt ?? null, ...hoursOf(i.apiSymbol) })),
      };
    });
    const cached = await deps.store.getCache(CATALOGUE_KEY);
    let lastChange: { at: string; changes: CatalogueChanges } | null = null;
    if (cached) {
      try {
        lastChange = { at: new Date(cached.fetchedAt).toISOString(), changes: JSON.parse(cached.value) as CatalogueChanges };
      } catch {
        lastChange = null;
      }
    }
    return {
      source: "Deriv active_symbols (public feed)",
      refreshedAt: instrumentsRefreshedAt ? new Date(instrumentsRefreshedAt).toISOString() : null,
      total: listed.length,
      families: families.filter((f) => f.count > 0),
      notOffered: families.filter((f) => f.count === 0 && f.family !== "other").map((f) => f.label),
      unclassified: families.find((f) => f.family === "other")?.instruments ?? [],
      unlisted: all.filter((i) => i.listed === false).map((i) => ({ apiSymbol: i.apiSymbol, name: i.name })),
      lastChange,
    };
  });

  // ---------- candles & ticks ----------

  app.get<{ Querystring: { symbol?: string; tf?: string; count?: string } }>("/candles", async (req, reply) => {
    const { symbol, tf = "1H" } = req.query;
    const count = Math.min(5000, Math.max(1, Number(req.query.count ?? 300) || 300));
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required (provider symbol, e.g. frxEURUSD)" });
    if (isTickTimeframe(tf)) {
      const r = await loadTickSeries(symbol, tf, Math.min(count, 1000));
      if (!r.ok) return reply.code(r.status).send(r.body);
      return r.data;
    }
    if (!isSupportedTimeframe(tf)) return reply.code(400).send({ error: `Unsupported timeframe ${tf}. Tick-built timeframes: ${TICK_TIMEFRAMES.join(", ")}` });
    const r = await loadSeries(symbol, tf, count);
    if (!r.ok) return reply.code(r.status).send(r.body);
    return r.data;
  });

  /**
   * Raw tick history: the newest `count` ticks (max 5,000), or the last
   * `minutes` (max 60). Ticks are cleaned and gaps reported, never filled.
   */
  app.get<{ Querystring: { symbol?: string; count?: string; minutes?: string } }>("/ticks", async (req, reply) => {
    const { symbol } = req.query;
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    const minutes = req.query.minutes !== undefined ? Number(req.query.minutes) : null;
    if (minutes !== null && !(minutes >= 1 && minutes <= 60)) return reply.code(400).send({ error: "minutes must be between 1 and 60" });
    const count = Math.min(5000, Math.max(1, Number(req.query.count ?? 1000) || 1000));
    try {
      const isOpen = await openCheck(symbol);
      const r = minutes !== null
        ? await deps.provider.getTickRange(symbol, { start: Math.floor(now() / 1000) - minutes * 60, maxTicks: 50_000, isOpen })
        : await deps.provider.getTickRange(symbol, { maxTicks: count, isOpen });
      return { symbol, kind: "ticks", source: "Deriv ticks_history", decimals: r.decimals, ticks: r.ticks, report: r.report, pages: r.pages, truncated: r.truncated };
    } catch (e) {
      const bad = e instanceof ProviderError && /invalid/i.test(`${e.code} ${e.message}`);
      return reply.code(bad ? 400 : 503).send({ error: bad ? (e as Error).message : "Tick history is unavailable right now." });
    }
  });

  /** Live subscription health: last tick, refilled ticks, re-subscriptions, gaps. */
  app.get("/ticks/health", async () => ({ feed: deps.provider.status(), subscriptions: deps.provider.tickHealth() }));

  /** Today's trading hours for the given symbols (or all known), with open-now. */
  app.get<{ Querystring: { symbols?: string } }>("/trading-times", async (req, reply) => {
    const h = await tradingHours();
    if (!h) return reply.code(503).send({ error: "Trading hours are unavailable right now." });
    const wanted = (req.query.symbols ?? "").split(",").map((s) => s.trim()).filter((s) => SYMBOL_RE.test(s));
    const nowSec = Math.floor(now() / 1000);
    const list = (wanted.length ? wanted : Object.keys(h)).filter((s) => h[s]).map((s) => ({ symbol: s, name: h[s]!.name, hours: describeHours(h[s]!), openNow: isOpenAt(h, s, nowSec) }));
    return { source: "Deriv trading_times", date: new Date(now()).toISOString().slice(0, 10), symbols: list };
  });

  // ---------- ICT analysis ----------

  /**
   * Family of a Deriv symbol, from the stored catalogue. Cached for a
   * minute, cleared on every catalogue refresh, and an empty list (before
   * the first discovery) is never cached.
   */
  const familyOfSymbol = async (symbol: string): Promise<string | null> => {
    if (!familyCache || now() - familyCache.at > 60_000) {
      const list = await deps.store.listInstruments("deriv").catch(() => []);
      const map = new Map(list.map((i) => [i.apiSymbol, i.family]));
      familyCache = list.length ? { at: now(), map } : null;
      return map.get(symbol) ?? null;
    }
    return familyCache.map.get(symbol) ?? null;
  };

  /** Engine settings: defaults for Forex, per-family settings for synthetics (Deriv Stage D). */
  const engineSettings = async (symbol: string, market: "forex" | "deriv", bars: Bar[], decimals: number) => {
    if (market !== "deriv") return { params: {}, notes: [] as string[], family: null as string | null };
    const family = await familyOfSymbol(symbol);
    return { ...syntheticEngineParams(family, bars, decimals), family };
  };

  const conceptKey = (symbol: string, tf: string) => `concepts:${symbol}:${tf}`;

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
    const tickTf = isTickTimeframe(tf);
    if (!tickTf && !isSupportedTimeframe(tf)) return reply.code(400).send({ error: `Unsupported timeframe ${tf}` });
    const market = marketOf(symbol, req.query.market);
    const r = tickTf ? await loadTickSeries(symbol, tf, Math.min(count, 1000)) : await loadSeries(symbol, tf, count);
    if (!r.ok) return reply.code(r.status).send(r.body);
    // Only closed bars are analysed; the forming bar is shown but never used.
    const closed = r.data.candles.filter((c) => c.complete);
    const keys = await keyLevelsFor(symbol, market, tf);
    const settings = await engineSettings(symbol, market, closed, r.data.decimals ?? 5);
    const analysis = analyze({ bars: closed, timeframe: tf, keyLevels: keys.levels, params: settings.params });
    const cached = await deps.store.getCache(conceptKey(symbol, tf)).catch(() => null);
    let conceptValidation: unknown = null;
    if (cached) {
      try {
        conceptValidation = JSON.parse(cached.value);
      } catch {
        conceptValidation = null;
      }
    }
    const notes = [
      keys.note,
      ...settings.notes,
      market === "deriv" ? "Synthetic index: liquidity levels are chart-based, not verified orders; no Forex sessions apply." : null,
      tickTf ? "Bars built from ticks. The same ICT rules are applied bar by bar; strategies are not validated on these bars yet." : null,
    ];
    return { series: r.data, analysis, market, notes: notes.filter(Boolean), conceptValidation };
  });

  const MTF_TFS = ["M", "W", "D", "4H", "1H", "15M", "5M", "1M"];
  /** Synthetics trade around the clock; 30M is part of their top-down view. */
  const MTF_TFS_DERIV = ["M", "W", "D", "4H", "1H", "30M", "15M", "5M", "1M"];

  /** Loads every timeframe once (cached) and builds the top-down view. */
  async function computeMtf(symbol: string, market: "forex" | "deriv") {
    const keys = await keyLevelsFor(symbol, market, "key");
    const analyses: Analysis[] = [];
    const bars: Record<string, Bar[]> = {};
    const missing: Array<{ timeframe: string; error: unknown }> = [];
    let stale = false;
    for (const tf of market === "deriv" ? MTF_TFS_DERIV : MTF_TFS) {
      const r = await loadSeries(symbol, tf, tf === "M" ? 60 : tf === "W" ? 104 : 300, { closedOnly: true });
      if (!r.ok) {
        missing.push({ timeframe: tf, error: r.body.error });
        continue;
      }
      if (r.data.provenance === "stale") stale = true;
      bars[tf] = r.data.candles.filter((c) => c.complete);
      const settings = await engineSettings(symbol, market, bars[tf]!, r.data.decimals ?? 5);
      analyses.push(analyze({ bars: bars[tf]!, timeframe: tf, keyLevels: keys.levels, params: settings.params }));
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
    // Synthetics run the family's strategies with its settings (Deriv Stage E).
    const family = market === "deriv" ? await familyOfSymbol(symbol) : null;
    const plan = market === "deriv" ? strategiesFor(family) : null;
    const roles = new Map(plan?.applicable.map((s) => [s.model.id, s.role]) ?? []);
    const models = plan ? plan.applicable.map((s) => s.model) : MODELS;
    const config = market === "deriv" ? syntheticModelConfig(family) : undefined;
    const synthetic = market === "deriv" ? { symbol, family } : undefined;
    const results: ModelResult[] = models.map((m) => {
      const useM15 = m.entryTimeframe === "15M" && byTf("15M") && r.bars["15M"];
      const entry = useM15 ? byTf("15M")! : m5;
      const entryBars = useM15 ? r.bars["15M"]! : r.bars["5M"]!;
      return m.evaluate({ market, entry, entryBars, context, mtf: r.mtf, config, synthetic });
    });
    const validations = new Map((await deps.store.listValidations(actor, symbol)).map((v) => [v.modelId, v]));
    const gated = (await risk.gate(actor, results, market, symbol)).map((res) => {
      const v = validations.get(res.modelId);
      const validated = v?.verdict === "validated";
      const withV = { ...res, statisticallyValidated: validated, validation: v ? { verdict: v.verdict, reason: String(v.detail.reason ?? ""), trades: Number(v.detail.trades ?? 0), runId: v.runId, updatedAt: v.updatedAt } : null };
      if (market !== "deriv") return withV;
      const role = roles.get(res.modelId) ?? "evaluate-only";
      const derivStatus = toDerivStatus(res.status);
      // "Setup confirmed" and "strategy validated" stay separate: a
      // recommendation needs both, and never comes from an evaluate-only strategy.
      const recommendation =
        role === "evaluate-only"
          ? { allowed: false, reason: "Evaluated only on synthetic indices: shown and backtested, never recommended." }
          : !validated
            ? { allowed: false, reason: v ? `Not validated on this index (${String(v.detail.reason ?? v.verdict)}). Shown for study only.` : "No backtest on this index yet, so it is not validated. Shown for study only." }
            : derivStatus !== "Confirmed setup"
              ? { allowed: false, reason: "Validated on this index, but no confirmed setup right now." }
              : { allowed: true, reason: "Confirmed setup from a strategy validated on this index by its own backtest. Not a promise of profit." };
      // Contract sizing is shown only with a recommendation, so an unvalidated setup never looks tradeable.
      const riskOut = recommendation.allowed ? (res as { risk?: unknown }).risk : (res as { risk?: { blocked?: boolean } }).risk?.blocked ? (res as { risk?: unknown }).risk : { sizing: "hidden", note: "Contract sizing is shown only for recommended setups." };
      return { ...withV, risk: riskOut, derivStatus, role, recommendation, notes: [...res.notes, stopBufferNote(family)] };
    });
    const excluded = plan?.excluded.map((e) => ({ modelId: e.strategy.model.id, modelName: e.strategy.model.name, reason: e.reason })) ?? [];
    return { ok: true as const, r, m5, results: gated, family, excluded };
  }

  /**
   * Concept validation against history (Deriv Stage D): how each ICT concept
   * behaved on this instrument and timeframe compared with random
   * placements. Computed on request from up to 5,000 closed bars and kept
   * for 6 hours. Results apply only to this instrument and timeframe.
   */
  const CONCEPT_TFS = ["1M", "5M", "15M", "30M", "1H", "4H"];
  type ConceptCheck = { ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string };
  const conceptJobs = new Map<string, Promise<ConceptCheck>>();
  const runConceptCheck = async (symbol: string, tf: string, refresh: boolean): Promise<ConceptCheck> => {
    const key = conceptKey(symbol, tf);
    const cached = await deps.store.getCache(key).catch(() => null);
    if (cached && !refresh && now() - cached.fetchedAt < 6 * 3600_000) {
      try {
        const v = JSON.parse(cached.value) as Record<string, unknown>;
        if (v.engineVersion === ENGINE_VERSION) return { ok: true as const, data: { ...v, cached: true } };
      } catch {
        /* recompute */
      }
    }
    let job = conceptJobs.get(key);
    if (!job) {
      job = (async (): Promise<ConceptCheck> => {
        const r = await loadSeries(symbol, tf, 5000);
        if (!r.ok) return { ok: false as const, status: r.status, error: String(r.body.error) };
        const market = marketOf(symbol);
        const closed = r.data.candles.filter((c) => c.complete);
        const settings = await engineSettings(symbol, market, closed, r.data.decimals ?? 5);
        const analysis = analyze({ bars: closed, timeframe: tf, params: settings.params });
        // Seed from the symbol and timeframe: repeatable, and independent per instrument.
        let seed = 7;
        for (const ch of `${symbol}|${tf}`) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
        await new Promise((res) => setImmediate(res));
        const validation: ConceptValidation = validateConcepts(closed, analysis, { seed });
        const data = {
          symbol,
          timeframe: tf,
          market,
          family: settings.family,
          engineVersion: ENGINE_VERSION,
          computedAt: new Date(now()).toISOString(),
          provenance: r.data.provenance,
          settingsNotes: settings.notes,
          validation,
          note: "Results apply only to this instrument and timeframe and say nothing about future profit.",
        };
        await deps.store.saveCache(key, JSON.stringify(data), now()).catch(() => undefined);
        return { ok: true as const, data: { ...data, cached: false } };
      })().finally(() => conceptJobs.delete(key));
      conceptJobs.set(key, job);
    }
    return job;
  };

  app.get<{ Querystring: { symbol?: string; tf?: string; refresh?: string } }>("/validations/concepts", async (req, reply) => {
    const { symbol, tf = "5M" } = req.query;
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    if (!CONCEPT_TFS.includes(tf)) return reply.code(400).send({ error: `Concept checks run on ${CONCEPT_TFS.join(", ")} (bars built from ticks are checked in Stage G).` });
    const r = await runConceptCheck(symbol, tf, req.query.refresh === "1");
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    return r.data;
  });

  app.get<{ Querystring: { symbol?: string; market?: string } }>("/setups", async (req, reply) => {
    const { symbol } = req.query;
    if (!symbol || !SYMBOL_RE.test(symbol)) return reply.code(400).send({ error: "symbol is required" });
    const market = marketOf(symbol, req.query.market);
    const e = await evaluateSetups(symbol, market, req.user!.email);
    if (!e.ok) return reply.code(503).send({ error: "5-minute data unavailable, so no model can be evaluated.", missing: e.r.missing });
    return { symbol, market, family: e.family, excluded: e.excluded, asOf: e.m5.asOf, stale: e.r.stale, missing: e.r.missing, results: e.results };
  });

  // ---------- unified dashboard (Stage H) ----------

  const getDashboardWatchlist = async (actor: string): Promise<DashboardWatchlist> => {
    const saved = (await deps.store.getSetting(actor, "dashboard").catch(() => null)) as Partial<DashboardWatchlist> | null;
    return { forex: saved?.forex ?? DEFAULT_DASHBOARD_WATCHLIST.forex, deriv: saved?.deriv ?? DEFAULT_DASHBOARD_WATCHLIST.deriv };
  };

  app.get("/dashboard/watchlist", async (req) => ({ watchlist: await getDashboardWatchlist(req.user!.email), max: MAX_PER_MARKET }));

  app.put<{ Body: unknown }>("/dashboard/watchlist", async (req, reply) => {
    const actor = req.user!.email;
    const v = validateDashboardWatchlist(req.body, await getDashboardWatchlist(actor));
    if (!v.ok) return reply.code(400).send({ error: v.error });
    const known = new Set((await deps.store.listInstruments()).map((i) => i.apiSymbol));
    const unknown = [...v.value.forex, ...v.value.deriv].filter((s) => known.size && !known.has(s));
    if (unknown.length) return reply.code(400).send({ error: `Not offered by the feed: ${unknown.join(", ")}.` });
    await deps.store.saveSetting(actor, "dashboard", v.value);
    dashboardCache.delete(actor);
    return { watchlist: v.value, max: MAX_PER_MARKET };
  });

  const DASHBOARD_TTL_MS = 90_000;
  /** Timeframes the HTF bias is built from: a gap in any of them hides the statuses. */
  const HTF_FOR_BIAS = ["M", "W", "D", "4H", "1H"];
  const dashboardCache = new Map<string, { at: number; data: Record<string, unknown> }>();
  const dashboardJobs = new Map<string, Promise<Record<string, unknown>>>();

  async function buildDashboard(actor: string): Promise<Record<string, unknown>> {
    const started = now();
    const watch = await getDashboardWatchlist(actor);
    const instruments = await deps.store.listInstruments().catch(() => []);
    const instOf = (s: string) => instruments.find((i) => i.apiSymbol === s);
    const hours = await tradingHours().catch(() => null);
    const nowSec = Math.floor(now() / 1000);
    const lastClose = (bars: Bar[] | undefined) => (bars?.length ? bars[bars.length - 1]!.close : null);

    const evaluate = async (symbol: string, market: "forex" | "deriv") => {
      try {
        let e = await evaluateSetups(symbol, market, actor);
        // A timeframe that failed to load changes the HTF bias: retry after a pause.
        const rateLimited = () => e.r.missing.some((m) => /rate limit/i.test(String(m.error ?? "")));
        // No retry once the feed says its rate limit is reached: retrying only spends more of it.
        for (let i = 0; i < 2 && e.r.missing.length && !rateLimited(); i++) {
          await new Promise((res) => setTimeout(res, deps.dashboardRetryMs ?? 2000));
          e = await evaluateSetups(symbol, market, actor);
        }
        const htfGap = e.r.missing.filter((m) => HTF_FOR_BIAS.includes(m.timeframe));
        if (htfGap.length) {
          // Never show statuses whose bias was worked out without the higher timeframes.
          return {
            symbol,
            ok: false,
            error: `Could not load the ${htfGap.map((m) => m.timeframe).join("/")} chart (${String(htfGap[0]!.error ?? "no reason given")}). Statuses are hidden because the bias would be worked out without it.${rateLimited() ? " The feed limits how often charts can be loaded; this clears within minutes." : ""}`,
            missing: e.r.missing.map((m) => m.timeframe),
          };
        }
        const base = {
          symbol,
          price: lastClose(e.r.bars["1M"]) ?? lastClose(e.r.bars["5M"]),
          decimals: instOf(symbol)?.decimals ?? null,
          stale: e.r.stale,
          htfBias: e.r.mtf?.htfBias ?? null,
          missing: e.r.missing.map((m) => m.timeframe),
        };
        if (!e.ok) return { ...base, ok: false, error: "5-minute data unavailable, so no model can be evaluated.", asOf: null, results: [], family: null };
        return { ...base, ok: true, asOf: e.m5.asOf, results: e.results as unknown as EvaluatedResult[], family: e.family, bars1m: e.r.bars["1M"] };
      } catch (err) {
        return { symbol, ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    // One symbol at a time: loading several in parallel made the feed drop the
    // monthly and weekly requests (seen live), which silently changed the HTF bias.
    const forex = (await mapLimit(watch.forex, 1, (s) => evaluate(s, "forex"))).map((x) => summariseForex(x));
    const deriv = (await mapLimit(watch.deriv, 1, (s) => evaluate(s, "deriv"))).map((x) =>
      summariseDeriv({ ...x, name: instOf(x.symbol)?.name ?? null, openNow: hours?.[x.symbol] ? isOpenAt(hours, x.symbol, nowSec) : null }),
    );

    // News applies to Forex only: windows for the watched pairs' currencies.
    let news: Record<string, unknown> = { available: false };
    try {
      const [{ events }, rules] = await Promise.all([calendar.all(actor), calendar.getRules(actor)]);
      const ccys = [...new Set(watch.forex.flatMap((s) => { const p = s.replace(/^frx/, ""); return [p.slice(0, 3), p.slice(3, 6)]; }))];
      const soon = filterEvents(events, { from: nowSec - 3600, to: nowSec + 24 * 3600, currencies: ccys, minImpact: "high" });
      const windows = newsWindows(filterEvents(events, { from: nowSec - 86400, to: nowSec + 7 * 86400, currencies: ccys, minImpact: "low" }), rules);
      news = {
        available: true,
        currencies: ccys,
        activeWindow: activeWindow(windows, nowSec) ?? null,
        nextWindow: nextWindow(windows, nowSec) ?? null,
        highImpactNext24h: soon.filter((e) => e.time >= nowSec - 3600).slice(0, 6).map((e) => ({ id: e.id, title: e.title, currency: e.currency, time: e.time, timeKnown: e.timeKnown })),
      };
    } catch (err) {
      news = { available: false, error: err instanceof Error ? err.message : String(err) };
    }

    const [riskStatus, validations, runs, unread, notes] = await Promise.all([
      risk.status(actor).catch(() => null),
      deps.store.listValidations(actor).catch(() => []),
      deps.store.listBacktests(actor, 6).catch(() => []),
      deps.store.unreadNotifications(actor).catch(() => 0),
      deps.store.listNotifications(actor, 5).catch(() => []),
    ]);

    const catalogue = instruments.filter((i) => i.market === "deriv" && i.listed !== false);
    const families: Record<string, number> = {};
    for (const i of catalogue) families[i.family ?? "other"] = (families[i.family ?? "other"] ?? 0) + 1;

    const ticks = deps.provider.tickHealth();
    return {
      generatedAt: new Date(now()).toISOString(),
      buildMs: now() - started,
      cacheSeconds: DASHBOARD_TTL_MS / 1000,
      watchlist: watch,
      headline: headline(forex, deriv),
      forex: { items: forex, news },
      deriv: {
        items: deriv,
        catalogue: { total: catalogue.length, suspended: catalogue.filter((i) => i.isSuspended).length, families },
        validatedPairs: validations.filter((v) => v.verdict === "validated").map((v) => ({ symbol: v.apiSymbol, modelId: v.modelId, runId: v.runId })),
        rules: [
          "Recommended = confirmed setup AND the strategy validated on this index by its own backtest.",
          "Results never carry over between indices. No sessions, no news, no spike timing.",
        ],
      },
      risk: riskStatus
        ? {
            currency: riskStatus.profile.accountCurrency,
            summary: riskStatus.summary,
            open: { forex: riskStatus.open.filter((t) => t.market === "forex").length, deriv: riskStatus.open.filter((t) => t.market === "deriv").length },
            maxTradesPerDay: (riskStatus.profile as { maxTradesPerDay?: number }).maxTradesPerDay ?? null,
          }
        : null,
      backtests: runs.map((b) => {
        const overall = (b.report as { overall?: { trades?: number; expectancyR?: number | null } } | null)?.overall;
        return { id: b.id, symbol: b.apiSymbol, market: b.market, status: b.status, createdAt: b.createdAt, execution: (b.params as { execution?: string }).execution ?? "bars", trades: overall?.trades ?? null, expectancyR: overall?.expectancyR ?? null };
      }),
      alerts: { unread, latest: notes.map((n) => ({ id: n.id, title: n.title, kind: n.kind, symbol: n.symbol, createdAt: n.createdAt, read: n.readAt !== null })) },
      system: {
        feed: deps.provider.status(),
        storage: deps.storeKind,
        ticks: { subscriptions: ticks.length, staleOver60s: ticks.filter((t) => (t.ageSec ?? 0) > 60).length },
      },
      notice: "Analysis only. No order is ever placed, changed or closed by this system. Nothing here promises profit.",
    };
  }

  app.get<{ Querystring: { refresh?: string } }>("/dashboard", async (req) => {
    const actor = req.user!.email;
    const hit = dashboardCache.get(actor);
    if (hit && req.query.refresh !== "1" && now() - hit.at < DASHBOARD_TTL_MS) return { ...hit.data, cached: true };
    let job = dashboardJobs.get(actor);
    if (!job) {
      job = buildDashboard(actor)
        .then((data) => {
          dashboardCache.set(actor, { at: now(), data });
          return data;
        })
        .finally(() => dashboardJobs.delete(actor));
      dashboardJobs.set(actor, job);
    }
    return { ...(await job), cached: false };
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
      // Synthetic indices are sized as Deriv multiplier contracts (Stage F).
      if (marketOf(b.symbol) === "deriv") return { market: "deriv", ...(await risk.sizeSynthetic(req.user!.email, { apiSymbol: b.symbol, entry, stop, target: numOr(b.target) ?? null, riskPct: numOr(b.riskPct) })) };
      return await risk.sizeAndCheck(req.user!.email, { apiSymbol: b.symbol, entry, stop, target: numOr(b.target) ?? null, riskPct: numOr(b.riskPct) });
    } catch (e) {
      return riskError(reply, e);
    }
  });

  /** Multiplier terms Deriv offers on a synthetic index (public contracts_for + a read-only quote). */
  app.get<{ Querystring: { symbol?: string } }>("/synthetic/terms", async (req, reply) => {
    const { symbol } = req.query;
    if (!symbol || !SYMBOL_RE.test(symbol) || marketOf(symbol) !== "deriv") return reply.code(400).send({ error: "a synthetic symbol is required" });
    const profile = await risk.getProfile(req.user!.email);
    const currency = ["USD", "EUR", "GBP", "AUD"].includes(profile.accountCurrency) ? profile.accountCurrency : "USD";
    try {
      const out: Record<string, unknown> = { symbol, currency, family: await familyOfSymbol(symbol), source: "Deriv contracts_for and proposal (read-only quotes)" };
      for (const type of ["MULTUP", "MULTDOWN"] as const) {
        try {
          const t = await risk.syntheticTerms(symbol, type, currency);
          out[type] = { multipliers: t.spec.multipliers, minStake: t.spec.minStake, maxStake: t.spec.maxStake, commissionPct: Math.round(t.commissionRate * 1e6) / 1e4, stopOutPct: Math.round(t.stopOutFraction * 1000) / 10, checkedAt: new Date(t.checkedAt * 1000).toISOString() };
        } catch (e) {
          out[type] = { unavailable: e instanceof Error ? e.message : String(e) };
        }
      }
      return out;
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
    if (marketOf(b.symbol) === "deriv") {
      // A synthetic trade you placed yourself on Deriv: stake and multiplier as in the contract.
      const stake = Number(b.stake);
      const multiplier = Number(b.multiplier);
      if (!(stake > 0) || stake > 100000 || !(multiplier > 0) || !(entry > 0) || !(stop > 0) || entry === stop) return reply.code(400).send({ error: "stake, multiplier, entry and stop are required" });
      if ((b.direction === "long") !== entry > stop) return reply.code(400).send({ error: "The stop must be below the entry for a long and above it for a short." });
      try {
        const t = await risk.logSyntheticTrade(req.user!.email, { apiSymbol: b.symbol, direction: b.direction, stake, multiplier, entry, stop, target: numOr(b.target) ?? null, commission: numOr(b.commission) ?? null, modelId: typeof b.modelId === "string" ? b.modelId : null, notes: typeof b.notes === "string" ? b.notes.slice(0, 2000) : "" });
        await deps.store.audit(req.user!.email, "trade_logged", { id: t.id, symbol: t.symbol });
        return t;
      } catch (e) {
        return riskError(reply, e);
      }
    }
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

  app.post<{ Params: { id: string }; Body: { exit?: unknown; pnl?: unknown } }>("/trades/:id/close", async (req, reply) => {
    const exit = Number(req.body?.exit);
    if (!(exit > 0)) return reply.code(400).send({ error: "exit price is required" });
    // Synthetic trades may record the actual result from the Deriv statement.
    const pnl = req.body?.pnl === undefined || req.body?.pnl === null || req.body?.pnl === "" ? null : Number(req.body.pnl);
    if (pnl !== null && !Number.isFinite(pnl)) return reply.code(400).send({ error: "pnl must be a number" });
    try {
      const t = await risk.closeTrade(req.user!.email, req.params.id, exit, pnl);
      if (!t) return reply.code(404).send({ error: "Open trade not found" });
      await deps.store.audit(req.user!.email, "trade_closed", { id: t.id, pnl: t.pnl });
      return t;
    } catch (e) {
      return riskError(reply, e);
    }
  });

  // ---------- economic calendar ----------

  const CCYS = ["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD"];

  app.get<{ Querystring: { from?: string; to?: string; currency?: string; impact?: string; market?: string } }>("/calendar", async (req, reply) => {
    if (req.query.market === "deriv") {
      return { applicable: false, message: "The economic calendar does not apply to Deriv synthetic indices: they are generated by Deriv's random number generator, not by economic news." };
    }
    const t = Math.floor(now() / 1000);
    const from = Number(req.query.from ?? t - 86400);
    const to = Number(req.query.to ?? t + 14 * 86400);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 120 * 86400) return reply.code(400).send({ error: "from/to must be epoch seconds, at most 120 days apart." });
    const currencies = (req.query.currency ?? "").split(",").map((c) => c.trim().toUpperCase()).filter((c) => CCYS.includes(c));
    const minImpact = (["high", "medium", "low"] as const).includes(req.query.impact as Impact) ? (req.query.impact as Impact) : "low";
    const actor = req.user!.email;
    const [{ events, sources }, rules] = await Promise.all([calendar.all(actor), calendar.getRules(actor)]);
    const list = filterEvents(events, { from, to, currencies, minImpact });
    return {
      applicable: true,
      now: t,
      events: list,
      windows: newsWindows(list, rules),
      rules,
      sources,
      notes: [
        "Forecasts (consensus) are not published by any free official source, so they are only shown for events you add yourself.",
        "The calendar shows when releases happen. It does not predict the direction of the market's reaction.",
      ],
    };
  });

  app.put<{ Body: unknown }>("/calendar/blackout", async (req, reply) => {
    const v = validateBlackout(req.body);
    if (!v.ok) return reply.code(400).send({ error: v.error });
    await deps.store.saveSetting(req.user!.email, "blackout", v.rules);
    await deps.store.audit(req.user!.email, "blackout_updated", v.rules as unknown as Record<string, unknown>);
    return v.rules;
  });

  const text = (v: unknown, max: number) => (v === undefined || v === null || v === "" ? null : typeof v === "string" && v.length <= max ? v.trim() : undefined);

  app.post<{ Body: Record<string, unknown> }>("/calendar/events", async (req, reply) => {
    const b = req.body ?? {};
    const title = text(b.title, 120);
    const time = Number(b.time);
    const t = Math.floor(now() / 1000);
    if (!title) return reply.code(400).send({ error: "title is required (up to 120 characters)." });
    if (typeof b.currency !== "string" || !CCYS.includes(b.currency)) return reply.code(400).send({ error: `currency must be one of ${CCYS.join(", ")}.` });
    if (!["high", "medium", "low"].includes(String(b.impact))) return reply.code(400).send({ error: "impact must be high, medium or low." });
    if (!Number.isInteger(time) || Math.abs(time - t) > 2 * 365 * 86400) return reply.code(400).send({ error: "time must be epoch seconds within two years of today." });
    const fields = { previous: text(b.previous, 40), forecast: text(b.forecast, 40), actual: text(b.actual, 40), sourceUrl: text(b.sourceUrl, 500), note: text(b.note, 500) };
    if (Object.values(fields).some((v) => v === undefined)) return reply.code(400).send({ error: "previous/forecast/actual up to 40 characters; note and source link up to 500." });
    if (fields.sourceUrl && !/^https:\/\//.test(fields.sourceUrl)) return reply.code(400).send({ error: "The source link must start with https://" });
    const e = await deps.store.addManualEvent({ actor: req.user!.email, title, currency: b.currency, impact: b.impact as Impact, time, previous: fields.previous!, forecast: fields.forecast!, actual: fields.actual!, sourceUrl: fields.sourceUrl!, note: fields.note ?? "" });
    await deps.store.audit(req.user!.email, "manual_event_added", { id: e.id, title });
    return e;
  });

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>("/calendar/events/:id", async (req, reply) => {
    const b = req.body ?? {};
    const patch: Record<string, string | null> = {};
    for (const k of ["previous", "forecast", "actual", "note"] as const) {
      if (b[k] === undefined) continue;
      const v = text(b[k], k === "note" ? 500 : 40);
      if (v === undefined) return reply.code(400).send({ error: `${k} is too long.` });
      patch[k] = k === "note" ? (v ?? "") : v;
    }
    const e = await deps.store.updateManualEvent(req.user!.email, req.params.id, patch);
    return e ?? reply.code(404).send({ error: "Event not found (only events you added can be edited)." });
  });

  app.delete<{ Params: { id: string } }>("/calendar/events/:id", async (req, reply) => {
    const ok = await deps.store.deleteManualEvent(req.user!.email, req.params.id);
    return ok ? { ok } : reply.code(404).send({ error: "Event not found." });
  });

  // ---------- alerts & notifications ----------

  app.get<{ Querystring: { limit?: string } }>("/notifications", async (req) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
    const [items, unread] = await Promise.all([deps.store.listNotifications(req.user!.email, limit), deps.store.unreadNotifications(req.user!.email)]);
    return { items, unread };
  });

  app.post<{ Body: { ids?: unknown } }>("/notifications/read", async (req, reply) => {
    const ids = req.body?.ids;
    if (ids !== "all" && !(Array.isArray(ids) && ids.every((x) => /^\d+$/.test(String(x))))) return reply.code(400).send({ error: 'ids must be "all" or a list of ids.' });
    await deps.store.markNotificationsRead(req.user!.email, ids === "all" ? "all" : (ids as unknown[]).map(String), Math.floor(now() / 1000));
    return { unread: await deps.store.unreadNotifications(req.user!.email) };
  });

  const modelIds = () => MODELS.map((m) => m.id as string);

  app.get("/alerts/settings", async (req) => ({
    settings: await alerts.getSettings(req.user!.email),
    kinds: ALERT_KINDS.map((k) => ({ id: k, label: ALERT_LABELS[k] })),
    models: MODELS.map((m) => ({ id: m.id, name: m.name })),
    channels: channels.map((c) => ({ id: c.id, name: c.name, configured: c.configured, hint: c.hint })),
    watcher: alerts.status(),
  }));

  app.put<{ Body: Record<string, unknown> }>("/alerts/settings", async (req, reply) => {
    const current = await alerts.getSettings(req.user!.email);
    const v = validateAlertSettings(req.body ?? {}, current, modelIds());
    if (!v.ok) return reply.code(400).send({ error: v.error });
    await deps.store.saveSetting(req.user!.email, "alerts", v.settings);
    await deps.store.audit(req.user!.email, "alert_settings_updated", v.settings as unknown as Record<string, unknown>);
    return v.settings;
  });

  /** Run the watcher now (also how tests drive it). */
  app.post("/alerts/run", async (_req, reply) => {
    const run = await alerts.tick();
    return run ?? reply.code(503).send({ error: "No user configured." });
  });

  // ---------- backtesting ----------

  app.post<{ Body: Record<string, unknown> }>("/backtests", async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.symbol !== "string" || !SYMBOL_RE.test(b.symbol)) return reply.code(400).send({ error: "symbol is required" });
    const market = marketOf(b.symbol);
    const family = market === "deriv" ? await familyOfSymbol(b.symbol) : null;
    const ids: string[] = market === "deriv" ? strategiesFor(family).applicable.map((s) => s.model.id) : MODELS.map((m) => m.id);
    const models = b.models === undefined ? ids : Array.isArray(b.models) ? [...new Set(b.models.map(String))] : [];
    if (!models.length || models.some((m) => !ids.includes(m))) return reply.code(400).send({ error: market === "deriv" ? `Choose from the strategies for this index: ${ids.join(", ")}.` : "Choose at least one known model." });
    const bars = b.bars === undefined ? 4000 : Number(b.bars);
    if (!Number.isInteger(bars) || bars < MIN_BARS || bars > MAX_BARS) return reply.code(400).send({ error: `bars must be a whole number from ${MIN_BARS} to ${MAX_BARS} (5-minute bars).` });
    let costPrice = 0;
    let costLabel = "no cost";
    if (market === "forex") {
      const pips = b.costPips === undefined ? 1 : Number(b.costPips);
      if (!Number.isFinite(pips) || pips < 0 || pips > 20) return reply.code(400).send({ error: "costPips must be between 0 and 20." });
      const inst = FOREX_INSTRUMENTS.find((i) => i.symbol === forexSymbolFromApi(b.symbol as string));
      if (!inst) return reply.code(400).send({ error: "Unsupported Forex instrument." });
      costPrice = pips * pipSize(inst);
      costLabel = `${pips} pip${pips === 1 ? "" : "s"}`;
    } else {
      const pts = b.costPoints === undefined ? 0 : Number(b.costPoints);
      if (!Number.isFinite(pts) || pts < 0 || pts > 1e6) return reply.code(400).send({ error: "costPoints must be zero or more." });
      costPrice = pts;
      costLabel = `${pts} price points`;
    }
    // Synthetics: contracts simulated on ticks by default (Deriv Stage G), over 1–5 days.
    const execution = market === "deriv" && b.execution !== "bars" ? "ticks" : "bars";
    const days = b.days === undefined ? 3 : Number(b.days);
    if (execution === "ticks" && (!Number.isInteger(days) || days < 1 || days > 5)) return reply.code(400).send({ error: "days must be a whole number from 1 to 5." });
    const run = await backtests.start(req.user!.email, b.symbol, market, { models: models as never, bars, costPrice, costLabel, family, execution, ...(execution === "ticks" ? { days, costLabel: "Deriv commission (from live terms)" } : {}) });
    await deps.store.audit(req.user!.email, "backtest_started", { id: run.id, symbol: b.symbol, models, bars });
    return run;
  });

  app.get<{ Querystring: { limit?: string } }>("/backtests", async (req) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 20) || 20));
    const runs = await deps.store.listBacktests(req.user!.email, limit);
    return { runs: await Promise.all(runs.map((r) => backtests.settle(r))) };
  });

  app.get<{ Params: { id: string } }>("/backtests/:id", async (req, reply) => {
    const r = await deps.store.getBacktest(req.user!.email, req.params.id);
    if (!r) return reply.code(404).send({ error: "Backtest not found." });
    const run = await backtests.settle(r);
    return { ...run, queuePosition: backtests.position(run.id) };
  });

  app.get<{ Params: { id: string } }>("/backtests/:id/bars", async (req, reply) => {
    const r = await deps.store.getBacktestBars(req.user!.email, req.params.id);
    if (!r) return reply.code(404).send({ error: "Backtest not found." });
    return { bars: r.bars, decimals: r.decimals, provenance: "historical" };
  });

  app.put<{ Params: { id: string }; Body: { drawings?: unknown } }>("/backtests/:id/drawings", { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const v = validateDrawings(req.body?.drawings);
    if (!v.ok) return reply.code(400).send({ error: v.error });
    const ok = await deps.store.saveDrawings(req.user!.email, req.params.id, v.drawings);
    return ok ? { drawings: v.drawings } : reply.code(404).send({ error: "Backtest not found." });
  });

  app.delete<{ Params: { id: string } }>("/backtests/:id", async (req, reply) => {
    const ok = await deps.store.deleteBacktest(req.user!.email, req.params.id);
    return ok ? { ok } : reply.code(404).send({ error: "Backtest not found." });
  });

  app.get<{ Querystring: { symbol?: string } }>("/validations", async (req) => ({ validations: await deps.store.listValidations(req.user!.email, req.query.symbol || undefined) }));

  // ---------- trading journal ----------

  app.get<{ Querystring: { from?: string; to?: string } }>("/journal", async (req, reply) => {
    const t = Math.floor(now() / 1000);
    const from = Number(req.query.from ?? t - 90 * 86400);
    const to = Number(req.query.to ?? t + 86400);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return reply.code(400).send({ error: "from/to must be epoch seconds." });
    const actor = req.user!.email;
    const [trades, profile] = await Promise.all([deps.store.listJournal(actor, from, to), risk.getProfile(actor)]);
    const names = Object.fromEntries(MODELS.map((m) => [m.id, m.name]));
    return { trades, stats: journalStats(trades, profile.timezone, names), emotions: EMOTIONS, mistakes: MISTAKES, timezone: profile.timezone, accountCurrency: profile.accountCurrency };
  });

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>("/journal/:id", async (req, reply) => {
    const v = validateJournal(req.body ?? {});
    if (!v.ok) return reply.code(400).send({ error: v.error });
    const t = await deps.store.updateJournal(req.user!.email, req.params.id, v.patch);
    return t ?? reply.code(404).send({ error: "Trade not found." });
  });

  const MAGIC: Record<string, (b: Buffer) => boolean> = {
    "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    "image/webp": (b) => b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP",
  };

  app.post<{ Params: { id: string }; Body: { imageBase64?: unknown; mediaType?: unknown; caption?: unknown } }>("/journal/:id/screenshots", { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const { imageBase64, mediaType, caption } = req.body ?? {};
    if (typeof mediaType !== "string" || !MAGIC[mediaType]) return reply.code(400).send({ error: "Use a PNG, JPEG or WebP image." });
    if (typeof imageBase64 !== "string" || !imageBase64) return reply.code(400).send({ error: "imageBase64 is required." });
    const data = Buffer.from(imageBase64, "base64");
    if (data.length > 2 * 1024 * 1024) return reply.code(413).send({ error: "Images must be 2 MB or smaller." });
    if (!MAGIC[mediaType]!(data)) return reply.code(400).send({ error: "The file content does not match its image type." });
    const actor = req.user!.email;
    const current = await deps.store.updateJournal(actor, req.params.id, {});
    if (!current) return reply.code(404).send({ error: "Trade not found." });
    if (current.screenshots.length >= 4) return reply.code(400).send({ error: "Up to 4 screenshots per trade." });
    const meta = await deps.store.addScreenshot(actor, req.params.id, mediaType, data, typeof caption === "string" ? caption.slice(0, 200) : "");
    return meta ?? reply.code(404).send({ error: "Trade not found." });
  });

  app.get<{ Params: { id: string } }>("/journal/screenshots/:id", async (req, reply) => {
    const img = await deps.store.getScreenshot(req.user!.email, req.params.id);
    if (!img) return reply.code(404).send({ error: "Screenshot not found." });
    return reply.type(img.mediaType).header("cache-control", "private, max-age=3600").header("x-content-type-options", "nosniff").send(img.data);
  });

  app.delete<{ Params: { id: string } }>("/journal/screenshots/:id", async (req, reply) => {
    const ok = await deps.store.deleteScreenshot(req.user!.email, req.params.id);
    return ok ? { ok } : reply.code(404).send({ error: "Screenshot not found." });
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
    const wanted = new Set(symbols);
    const offGap = deps.provider.onTickGap((g) => wanted.has(g.symbol) && send("gap", g));
    const hb = setInterval(() => res.write(": heartbeat\n\n"), deps.sseHeartbeatMs ?? 15000);
    req.raw.on("close", () => {
      clearInterval(hb);
      offStatus();
      offGap();
      for (const off of offs) off();
    });
  });

  /**
   * Start-up diagnostics written to the logs: proves the deployed server sees
   * real instruments, real candles, the calendar sources and the full model
   * pipeline. Logs counts and states only, never secrets or personal data.
   */
  const selfCheck = async () => {
    const out: Record<string, unknown> = {};
    const step = async (name: string, fn: () => Promise<unknown>) => {
      try {
        out[name] = await fn();
      } catch (e) {
        // Some errors carry no message (e.g. AggregateError from a failed connection): record what they are.
        const err = e as Error & { errors?: unknown[]; code?: string };
        out[name] = {
          error: e instanceof Error ? e.message || `${err.name}${err.code ? ` ${err.code}` : ""}` : String(e),
          ...(e instanceof Error && !e.message ? { name: err.name, inner: (err.errors ?? []).map((x) => String((x as Error)?.message ?? x)).slice(0, 3), stack: (err.stack ?? "").split("\n").slice(0, 4).join(" | ") } : {}),
        };
      }
    };
    await step("instruments", async () => {
      const { list, changes } = await refreshInstruments();
      const forex = list.filter((i) => i.market === "forex");
      return { forex: forex.length, supportedForex: forex.filter((i) => i.forexSymbol).map((i) => i.forexSymbol).sort(), deriv: list.filter((i) => i.market === "deriv").length, derivByFamily: Object.fromEntries([...new Set(list.filter((i) => i.market === "deriv").map((i) => i.family))].map((f) => [f, list.filter((i) => i.family === f).length])), changes };
    });
    // Research (Deriv Stage A): which read-only calls answer without an account.
    const research = (deps.provider as unknown as { research?: (c: "contracts_for" | "trading_times", a: string) => Promise<Record<string, unknown>> }).research;
    if (research) {
      await step("research contracts_for R_75", async () => {
        const r = await research.call(deps.provider, "contracts_for", "R_75");
        const cf = r.contracts_for as { available?: Array<Record<string, unknown>> } | undefined;
        const avail = cf?.available ?? [];
        return { answered: !!cf, contracts: avail.length, keys: [...new Set(avail.flatMap((x) => Object.keys(x)))].sort(), types: [...new Set(avail.map((x) => x.contract_type))].sort(), example: avail.find((x) => x.contract_type === "MULTUP") ?? avail[0] ?? null };
      });
    }
    // Deriv Stage F research: how the public proposal call prices a multiplier (read-only, never bought).
    const preview = (deps.provider as unknown as { previewContract?: (p: Record<string, unknown>) => Promise<Record<string, unknown>> }).previewContract;
    if (preview) {
      const shapes: Array<[string, Record<string, unknown>]> = [
        ["symbol", { amount: 10, basis: "stake", contract_type: "MULTUP", currency: "USD", symbol: "R_75", multiplier: 100, limit_order: { stop_loss: 3, take_profit: 6 } }],
        ["underlying_symbol", { amount: 10, basis: "stake", contract_type: "MULTUP", currency: "USD", underlying_symbol: "R_75", multiplier: 100, limit_order: { stop_loss: 3, take_profit: 6 } }],
        ["boom down", { amount: 10, basis: "stake", contract_type: "MULTDOWN", currency: "USD", underlying_symbol: "BOOM1000", multiplier: 100, limit_order: { stop_loss: 3 } }],
      ];
      for (const [name, p] of shapes) {
        await step(`research proposal ${name}`, async () => {
          try {
            const r = await preview.call(deps.provider, p);
            return { answered: true, keys: Object.keys(r), proposal: r.proposal ?? null, error: r.error ?? null };
          } catch (e) {
            return { answered: false, error: e instanceof Error ? e.message : String(e) };
          }
        });
      }
    }
    // Deriv Stage B: tick history against the real feed.
    const nowSec = Math.floor(now() / 1000);
    await step("ticks 1HZ75V 2h", async () => {
      const r = await deps.provider.getTickRange("1HZ75V", { start: nowSec - 7200, maxTicks: 50_000 });
      return { ticks: r.ticks.length, pages: r.pages, truncated: r.truncated, first: r.ticks[0]?.epoch, last: r.ticks.at(-1)?.epoch, report: { ...r.report, gaps: r.report.gaps.slice(0, 3), gapCount: r.report.gaps.length } };
    });
    await step("ticks vs Deriv 1M candles R_75", async () => {
      const r = await deps.provider.getTickRange("R_75", { start: nowSec - 1860, maxTicks: 50_000 });
      const built = ticksToCandles(r.ticks, 60, nowSec).filter((c) => c.complete);
      const native = (await deps.provider.getCandles("R_75", "1M", { count: 40 })).candles.filter((c) => c.complete);
      const byTime = new Map(native.map((c) => [c.time, c]));
      const d = r.decimals ?? 4;
      const eq = (a: number, b: number) => a.toFixed(d) === b.toFixed(d);
      let compared = 0;
      let matched = 0;
      const mismatches: unknown[] = [];
      for (const b of built.slice(1)) {
        const n = byTime.get(b.time);
        if (!n) continue;
        compared++;
        if (eq(b.open, n.open) && eq(b.high, n.high) && eq(b.low, n.low) && eq(b.close, n.close)) matched++;
        else if (mismatches.length < 3) mismatches.push({ time: b.time, fromTicks: [b.open, b.high, b.low, b.close], deriv: [n.open, n.high, n.low, n.close] });
      }
      return { ticks: r.ticks.length, compared, matched, mismatches };
    });
    await step("tick bars 1HZ75V 100T", async () => {
      const s = await deps.provider.getTickCandles("1HZ75V", "100T", { count: 50 });
      return { bars: s.candles.length, complete: s.candles.filter((c) => c.complete).length, first: s.candles[0]?.time, ticksKept: s.tickReport?.kept, gaps: s.tickReport?.gaps.length };
    });
    for (const [sym, tf] of [["R_75", "5M"], ["BOOM1000", "1M"], ["stpRNG", "5M"]] as const) {
      await step(`concept check ${sym} ${tf}`, async () => {
        const r = await runConceptCheck(sym, tf, true);
        if (!r.ok) return { error: r.error };
        const v = r.data.validation as ConceptValidation;
        return { family: r.data.family, bars: v.bars, settings: r.data.settingsNotes, results: v.results.map((x) => `${x.key}: ${x.verdict} (${x.events} ev, ${x.rate === null ? "-" : Math.round(x.rate * 100)}% vs ${x.baselineRate === null ? "-" : Math.round(x.baselineRate * 100)}%, ci ${x.ciLow === null ? "-" : Math.round(x.ciLow * 100)}..${x.ciHigh === null ? "-" : Math.round(x.ciHigh * 100)})`) };
      });
    }
    await step("trading hours", async () => {
      const h = await tradingHours();
      if (!h) return { available: false };
      const pick = ["R_75", "1HZ75V", "BOOM1000", "WLDEUR", "WLDXAU", "RDBULL", "stpRNG"].filter((s) => h[s]);
      return { symbols: Object.keys(h).length, sample: Object.fromEntries(pick.map((s) => [s, { hours: describeHours(h[s]!), openNow: isOpenAt(h, s, nowSec) }])) };
    });
    for (const [sym, tf] of [["frxEURUSD", "5M"], ["R_75", "1M"], ["frxEURUSD", "W"]] as const) {
      await step(`candles ${sym} ${tf}`, async () => {
        const c = await deps.provider.getCandles(sym, tf, { count: 300 });
        const closed = c.candles.filter((x) => x.complete);
        const last = closed.at(-1);
        return { kind: c.kind, bars: c.candles.length, closed: closed.length, decimals: c.decimals, lastClosedAt: last ? new Date(last.time * 1000).toISOString() : null, lastClose: last?.close ?? null, validation: c.validation };
      });
    }
    if (deps.auth) {
      const actor = deps.auth.adminEmail;
      await step("setups frxEURUSD", async () => {
        const e = await evaluateSetups("frxEURUSD", "forex", actor);
        if (!e.ok) return { ok: false, missing: e.r.missing.map((m) => m.timeframe) };
        return { ok: true, stale: e.r.stale, asOf: e.m5.asOf ? new Date(e.m5.asOf * 1000).toISOString() : null, htfBias: e.r.mtf?.htfBias, statuses: e.results.map((r) => `${r.modelId}:${r.status}`) };
      });
      // Deriv Stage G: one real 3-day tick backtest per index (saved as a normal run you can open).
      // Runs once per backtest-engine version, not on every wake from sleep.
      const onceKey = `selfcheck:tick-backtests:${BACKTEST_ENGINE_VERSION}`;
      if (deps.selfCheckTickBacktests && !(await deps.store.getCache(onceKey).catch(() => null))) {
        await deps.store.saveCache(onceKey, "started", now()).catch(() => undefined);
        for (const sym of ["R_75", "BOOM1000"]) {
          await step(`tick backtest ${sym} 3 days`, async () => {
            const family = await familyOfSymbol(sym);
            const models = strategiesFor(family).applicable.map((x) => x.model.id);
            const run = await backtests.start(actor, sym, "deriv", { models: models as never, bars: 864, costPrice: 0, costLabel: "Deriv commission (from live terms)", family, execution: "ticks", days: 3 });
            const t0 = Date.now();
            let r = await deps.store.getBacktest(actor, run.id);
            while (r && r.status !== "done" && r.status !== "failed" && Date.now() - t0 < 8 * 60_000) {
              await new Promise((res) => setTimeout(res, 3000));
              r = await deps.store.getBacktest(actor, run.id);
            }
            if (!r || r.status !== "done") return { status: r?.status ?? "missing", error: r?.error ?? null, seconds: Math.round((Date.now() - t0) / 1000) };
            const rep = r.report as unknown as { overall: { trades: number; expectancyR: number | null; winRate: number | null }; outcomes: Record<string, number>; byRegime: Array<{ key: string; stats: { trades: number; expectancyR: number | null } }>; contract: Record<string, unknown>; byModel: Array<{ modelId: string; stats: { trades: number; expectancyR: number | null }; validation: { verdict: string } }> };
            return {
              seconds: Math.round((Date.now() - t0) / 1000),
              notes: r.notes.filter((n) => n.startsWith("Ticks tested")),
              overall: rep.overall,
              outcomes: Object.fromEntries(Object.entries(rep.outcomes).filter(([, n]) => n > 0)),
              byRegime: rep.byRegime.map((g) => `${g.key}: ${g.stats.trades} trades, ${g.stats.expectancyR}R`),
              contract: rep.contract,
              byModel: rep.byModel.map((m) => `${m.modelId}: ${m.stats.trades} trades, ${m.stats.expectancyR}R, ${m.validation.verdict}`),
            };
          });
        }
      }
      // Deriv Stage F: size a contract from the live price and check it against Deriv's own quote.
      for (const [sym, dir] of [["R_75", "long"], ["BOOM1000", "short"]] as const) {
        await step(`contract sizing ${sym}`, async () => {
          const r = await loadSeries(sym, "1M", 3);
          const last = r.ok ? r.data.candles.at(-1)?.close : undefined;
          if (!last) return { error: "no price" };
          const dist = last * 0.002;
          const entry = last;
          const stop = dir === "long" ? last - dist : last + dist;
          const target = dir === "long" ? last + 3 * dist : last - 3 * dist;
          const z = await risk.sizeSynthetic(actor, { apiSymbol: sym, entry, stop, target });
          const c = z.sizing.chosen;
          return {
            family: z.family,
            riskAmount: z.riskAmount,
            maxWorstCase: z.maxWorstCase,
            chosen: c ? { type: z.sizing.contractType, multiplier: c.multiplier, stake: c.stake, stopLoss: c.stopLossAmount, takeProfit: c.takeProfitAmount, commission: c.commission, stopFraction: c.stopFraction } : null,
            derivQuote: z.quote ? { commission: z.quote.commission, stopDistanceDeriv: z.quote.stopDistance.deriv, stopDistancePlan: z.quote.stopDistance.plan } : null,
            allowed: z.evaluation.allowed,
          };
        });
      }
      for (const sym of ["R_75", "BOOM1000", "CRASH500", "stpRNG"]) {
        await step(`synthetic setups ${sym}`, async () => {
          const e = await evaluateSetups(sym, "deriv", actor);
          if (!e.ok) return { ok: false, missing: e.r.missing.map((m) => m.timeframe) };
          return {
            family: e.family,
            excluded: e.excluded.map((x) => x.modelId),
            strategies: e.results.map((r) => {
              const g = r as typeof r & { derivStatus?: string; role?: string; recommendation?: { allowed: boolean } };
              return `${r.modelId}:${g.derivStatus}${g.role === "evaluate-only" ? " (eval)" : ""}${g.recommendation?.allowed ? " RECOMMENDED" : ""}${r.direction && g.derivStatus !== "No trade" ? ` ${r.direction}` : ""}`;
            }),
          };
        });
      }
      await step("calendar", async () => {
        const c = await calendar.all(actor);
        return { events: c.events.length, sources: c.sources.map((x) => (x.state === "live" || x.state === "schedule" ? `${x.key}:${x.state}` : `${x.key}:${x.state} (${x.detail})`)) };
      });
      // Stage H: the unified dashboard as the admin sees it (also warms its cache).
      await step("dashboard", async () => {
        const d = await buildDashboard(actor);
        dashboardCache.set(actor, { at: now(), data: d });
        const f = d.forex as { items: ForexWatchItem[]; news: { available: boolean; activeWindow?: unknown; highImpactNext24h?: unknown[] } };
        const z = d.deriv as { items: DerivWatchItem[]; catalogue: unknown; validatedPairs: unknown[] };
        return {
          buildMs: d.buildMs,
          headline: d.headline,
          forex: f.items.map((i) => `${i.symbol}: ${i.error ?? `${i.htfBias} bias, ${i.counts.confirmed} confirmed, ${i.counts.developing} developing${i.counts.blocked ? `, ${i.counts.blocked} blocked` : ""}`}`),
          news: { available: f.news.available, inWindow: !!f.news.activeWindow, highImpactNext24h: f.news.highImpactNext24h?.length ?? 0 },
          deriv: z.items.map((i) => `${i.symbol}: ${i.error ?? `${i.htfBias} bias${i.stale ? " STALE" : ""}${i.missing.length ? ` missing ${i.missing.join("/")}` : ""}, ${i.counts.recommended} recommended, ${i.counts.confirmed} confirmed, ${i.counts.monitoring} monitoring${i.spikes ? `, ${i.spikes.count} spikes in ${i.spikes.windowBars} bars` : ""}`}`),
          catalogue: z.catalogue,
          validatedPairs: z.validatedPairs.length,
          risk: d.risk,
          // Same data, evaluated again straight away: the dashboard must match the Signals view.
          agreesWithSetups: await (async () => {
            const first = z.items[0];
            if (!first || first.error) return null;
            const e = await evaluateSetups(first.symbol, "deriv", actor);
            if (!e.ok) return null;
            const a = Object.fromEntries(e.results.map((r) => [r.modelId, (r as { derivStatus?: string }).derivStatus]));
            const b = Object.fromEntries(first.strategies.map((s) => [s.modelId, s.status]));
            const diff = Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => `${k}: setups ${a[k]} vs dashboard ${b[k]}`);
            return { symbol: first.symbol, match: diff.length === 0, diff, fresh: { htfBias: e.r.mtf?.htfBias ?? null, stale: e.r.stale, missing: e.r.missing.map((m) => m.timeframe) }, dashboard: { htfBias: first.htfBias, stale: first.stale, missing: first.missing } };
          })(),
        };
      });
    }
    out.memoryMb = Math.round(process.memoryUsage().rss / 1048576);
    return out;
  };
  app.decorate("selfCheck", selfCheck);

  return app;
}
