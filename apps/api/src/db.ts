import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { Candle, DiscoveredInstrument, SeriesKind } from "@ict/market-data";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

export interface Store {
  migrate(): Promise<string[]>;
  upsertInstruments(list: DiscoveredInstrument[]): Promise<void>;
  listInstruments(market?: "forex" | "deriv"): Promise<DiscoveredInstrument[]>;
  /** Stores only complete bars; returns how many were written. */
  upsertCandles(symbol: string, timeframe: string, kind: Exclude<SeriesKind, "ticks">, provider: string, candles: Candle[]): Promise<number>;
  getCandles(symbol: string, timeframe: string, limit: number): Promise<{ candles: Candle[]; kind: SeriesKind | null; lastIngestedAt: Date | null }>;
  audit(actor: string, action: string, detail?: Record<string, unknown>): Promise<void>;
  saveAiMessage(m: AiMessage): Promise<void>;
  getRiskProfile(actor: string): Promise<Record<string, unknown> | null>;
  saveRiskProfile(actor: string, profile: Record<string, unknown>): Promise<void>;
  listTrades(actor: string, sinceEpoch: number): Promise<StoredTrade[]>;
  addTrade(t: Omit<StoredTrade, "id" | "exit" | "pnl" | "closedAt">): Promise<StoredTrade>;
  closeTrade(actor: string, id: string, exit: number, pnl: number, closedAt: number): Promise<StoredTrade | null>;
  getSetting(actor: string, key: string): Promise<unknown | null>;
  saveSetting(actor: string, key: string, value: unknown): Promise<void>;
  getCache(key: string): Promise<{ value: string; fetchedAt: number } | null>;
  saveCache(key: string, value: string, fetchedAt: number): Promise<void>;
  listManualEvents(actor: string): Promise<ManualEvent[]>;
  addManualEvent(e: Omit<ManualEvent, "id">): Promise<ManualEvent>;
  updateManualEvent(actor: string, id: string, patch: Partial<Pick<ManualEvent, "previous" | "forecast" | "actual" | "note">>): Promise<ManualEvent | null>;
  deleteManualEvent(actor: string, id: string): Promise<boolean>;
  /** Returns null when an alert with the same dedupe key already exists. */
  addNotification(n: NewNotification): Promise<StoredNotification | null>;
  listNotifications(actor: string, limit: number): Promise<StoredNotification[]>;
  unreadNotifications(actor: string): Promise<number>;
  markNotificationsRead(actor: string, ids: string[] | "all", at: number): Promise<void>;
  listJournal(actor: string, since: number, until: number): Promise<JournalTrade[]>;
  updateJournal(actor: string, tradeId: string, patch: Partial<JournalEntry>): Promise<JournalTrade | null>;
  /** Returns null when the trade does not exist for this user. */
  addScreenshot(actor: string, tradeId: string, mediaType: string, data: Buffer, caption: string): Promise<ScreenshotMeta | null>;
  getScreenshot(actor: string, id: string): Promise<{ mediaType: string; data: Buffer } | null>;
  deleteScreenshot(actor: string, id: string): Promise<boolean>;
  createBacktest(r: { actor: string; apiSymbol: string; market: "forex" | "deriv"; params: Record<string, unknown> }): Promise<BacktestRun>;
  updateBacktest(id: string, patch: Partial<Pick<BacktestRun, "status" | "progress" | "error" | "periodFrom" | "periodTo" | "report" | "trades" | "notes" | "finishedAt"> & { bars: number[][]; decimals: number }>): Promise<void>;
  /** The 5-minute bars a run used, as [time, open, high, low, close]. */
  getBacktestBars(actor: string, id: string): Promise<{ bars: number[][]; decimals: number | null } | null>;
  saveDrawings(actor: string, id: string, drawings: unknown[]): Promise<boolean>;
  getBacktest(actor: string, id: string): Promise<BacktestRun | null>;
  /** Newest first, without trade lists. */
  listBacktests(actor: string, limit: number): Promise<BacktestRun[]>;
  deleteBacktest(actor: string, id: string): Promise<boolean>;
  saveValidation(v: ModelValidation): Promise<void>;
  listValidations(actor: string, apiSymbol?: string): Promise<ModelValidation[]>;
  getCredentials(email: string): Promise<{ passwordHash: string; sessionVersion: number } | null>;
  saveCredentials(email: string, passwordHash: string, sessionVersion: number): Promise<void>;
  close(): Promise<void>;
}

export interface JournalEntry {
  planFollowed: boolean | null;
  emotionBefore: string | null;
  emotionAfter: string | null;
  mistakes: string[];
  lessons: string;
  rating: number | null;
  tags: string[];
  notes: string;
}

export interface ScreenshotMeta {
  id: string;
  tradeId: string;
  mediaType: string;
  bytes: number;
  caption: string;
  createdAt: number;
}

export interface JournalTrade extends StoredTrade {
  journal: JournalEntry;
  screenshots: ScreenshotMeta[];
}

export type BacktestStatus = "queued" | "loading" | "running" | "done" | "failed";

export interface BacktestRun {
  id: string;
  actor: string;
  apiSymbol: string;
  market: "forex" | "deriv";
  params: Record<string, unknown>;
  status: BacktestStatus;
  progress: number;
  error: string | null;
  periodFrom: number | null;
  periodTo: number | null;
  report: unknown | null;
  trades: unknown[] | null;
  notes: string[];
  drawings: unknown[];
  createdAt: number;
  finishedAt: number | null;
}

export interface ModelValidation {
  actor: string;
  apiSymbol: string;
  modelId: string;
  verdict: "validated" | "inconclusive" | "negative" | "insufficient";
  detail: Record<string, unknown>;
  runId: string | null;
  updatedAt: number;
}

function rowToJournal(r: Record<string, unknown>, shots: ScreenshotMeta[]): JournalTrade {
  return {
    ...rowToTrade(r),
    journal: {
      planFollowed: (r.plan_followed as boolean | null) ?? null,
      emotionBefore: (r.emotion_before as string | null) ?? null,
      emotionAfter: (r.emotion_after as string | null) ?? null,
      mistakes: (r.mistakes as string[]) ?? [],
      lessons: String(r.lessons ?? ""),
      rating: r.rating === null || r.rating === undefined ? null : Number(r.rating),
      tags: (r.tags as string[]) ?? [],
      notes: String(r.notes ?? ""),
    },
    screenshots: shots.filter((x) => x.tradeId === String(r.id)),
  };
}

function rowToShot(r: Record<string, unknown>): ScreenshotMeta {
  return { id: String(r.id), tradeId: String(r.trade_id), mediaType: String(r.media_type), bytes: Number(r.bytes), caption: String(r.caption ?? ""), createdAt: epoch(r.created_at)! };
}

function rowToRun(r: Record<string, unknown>): BacktestRun {
  return {
    id: String(r.id),
    actor: String(r.actor),
    apiSymbol: String(r.api_symbol),
    market: r.market as "forex" | "deriv",
    params: (r.params as Record<string, unknown>) ?? {},
    status: r.status as BacktestStatus,
    progress: Number(r.progress ?? 0),
    error: (r.error as string | null) ?? null,
    periodFrom: epoch(r.period_from),
    periodTo: epoch(r.period_to),
    report: r.report ?? null,
    trades: (r.trades as unknown[] | null) ?? null,
    notes: (r.notes as string[]) ?? [],
    drawings: (r.drawings as unknown[]) ?? [],
    createdAt: epoch(r.created_at)!,
    finishedAt: epoch(r.finished_at),
  };
}

export interface ManualEvent {
  id: string;
  actor: string;
  title: string;
  currency: string;
  impact: "high" | "medium" | "low";
  time: number;
  previous: string | null;
  forecast: string | null;
  actual: string | null;
  sourceUrl: string | null;
  note: string;
}

export type Severity = "info" | "warning" | "important";

export interface NewNotification {
  actor: string;
  dedupeKey: string;
  kind: string;
  severity: Severity;
  title: string;
  body: string;
  symbol: string | null;
  data: Record<string, unknown>;
  createdAt: number;
}

export interface StoredNotification extends Omit<NewNotification, "dedupeKey"> {
  id: string;
  readAt: number | null;
}

const epoch = (v: unknown) => (v ? Math.floor(new Date(v as string).getTime() / 1000) : null);

function rowToEvent(r: Record<string, unknown>): ManualEvent {
  return {
    id: String(r.id),
    actor: String(r.actor),
    title: String(r.title),
    currency: String(r.currency),
    impact: r.impact as ManualEvent["impact"],
    time: epoch(r.event_time)!,
    previous: (r.previous as string | null) ?? null,
    forecast: (r.forecast as string | null) ?? null,
    actual: (r.actual as string | null) ?? null,
    sourceUrl: (r.source_url as string | null) ?? null,
    note: String(r.note ?? ""),
  };
}

function rowToNotification(r: Record<string, unknown>): StoredNotification {
  return {
    id: String(r.id),
    actor: String(r.actor),
    kind: String(r.kind),
    severity: r.severity as Severity,
    title: String(r.title),
    body: String(r.body),
    symbol: (r.symbol as string | null) ?? null,
    data: (r.data as Record<string, unknown>) ?? {},
    createdAt: epoch(r.created_at)!,
    readAt: epoch(r.read_at),
  };
}

export interface StoredTrade {
  id: string;
  actor: string;
  apiSymbol: string;
  symbol: string;
  market: "forex" | "deriv";
  direction: "long" | "short";
  lots: number;
  entry: number;
  stop: number;
  target: number | null;
  exit: number | null;
  riskAmount: number;
  pnl: number | null;
  modelId: string | null;
  notes: string;
  openedAt: number;
  closedAt: number | null;
  /** Synthetic trades: the multiplier contract (lots then holds the stake). */
  contract?: TradeContract | null;
}

export interface TradeContract {
  type: "MULTUP" | "MULTDOWN";
  multiplier: number;
  stake: number;
  commission: number;
  /** The most the trade can lose: the stake. */
  worstCase: number;
}

function rowToTrade(r: Record<string, unknown>): StoredTrade {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const t = (v: unknown) => (v ? Math.floor(new Date(v as string).getTime() / 1000) : null);
  return {
    id: String(r.id),
    actor: String(r.actor),
    apiSymbol: String(r.api_symbol),
    symbol: String(r.symbol),
    market: r.market as "forex" | "deriv",
    direction: r.direction as "long" | "short",
    lots: Number(r.lots),
    entry: Number(r.entry),
    stop: Number(r.stop),
    target: num(r.target),
    exit: num(r.exit_price),
    riskAmount: Number(r.risk_amount),
    pnl: num(r.pnl),
    modelId: (r.model_id as string | null) ?? null,
    notes: String(r.notes ?? ""),
    openedAt: t(r.opened_at)!,
    closedAt: t(r.closed_at),
    contract: (r.contract as TradeContract | null) ?? null,
  };
}

export interface AiMessage {
  actor: string;
  kind: "ask" | "screenshot";
  symbol: string | null;
  question: string;
  answer: string;
  source: string;
  model: string | null;
  noTrade: boolean | null;
  warnings: string[];
  citedFacts: string[];
}

/**
 * The pg driver already treats sslmode=require/prefer/verify-ca as verify-full
 * (certificate and host checked) and warns that this will change. Say so
 * explicitly, so the strict behaviour is kept and the warning goes away.
 */
export function strictSsl(url: string): string {
  return url.replace(/([?&])sslmode=(require|prefer|verify-ca)(?=&|$)/, "$1sslmode=verify-full");
}

const CONNECT_CODES = new Set(["ETIMEDOUT", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "EAI_AGAIN", "ENOTFOUND"]);

/**
 * True when the database could not be reached at all (nothing was sent),
 * so the operation can safely be tried again. Seen on Render → Neon on
 * 30 Nov 2026 as an AggregateError ETIMEDOUT while Neon's free tier woke up.
 */
export function isConnectError(e: unknown): boolean {
  const err = e as { name?: string; code?: string; message?: string } | null;
  if (!err) return false;
  if (err.name === "AggregateError") return true;
  if (err.code && CONNECT_CODES.has(err.code)) return true;
  return /timeout exceeded when trying to connect|Connection terminated due to connection timeout/i.test(err.message ?? "");
}

/** Runs `fn`, retrying only connection failures, with growing pauses. */
export async function withConnectRetry<T>(fn: () => Promise<T>, delaysMs: number[] = [500, 1500, 4000]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!isConnectError(e) || attempt >= delaysMs.length) throw e;
      await new Promise((r) => setTimeout(r, delaysMs[attempt]));
    }
  }
}

export function createPgStore(connectionString: string): Store {
  const raw = new pg.Pool({ connectionString: strictSsl(connectionString), max: 5, connectionTimeoutMillis: 10_000 });
  // Every query and transaction connection retries if the database could not be reached.
  const pool = {
    query: ((...args: Parameters<pg.Pool["query"]>) => withConnectRetry(() => (raw.query as (...a: unknown[]) => Promise<unknown>)(...args))) as pg.Pool["query"],
    connect: () => withConnectRetry(() => raw.connect()),
  };

  return {
    async migrate() {
      await pool.query("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
      const done = new Set((await pool.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
      const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
      const applied: string[] = [];
      for (const f of files) {
        if (done.has(f)) continue;
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
          await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
          await client.query("COMMIT");
          applied.push(f);
        } catch (e) {
          await client.query("ROLLBACK");
          throw e;
        } finally {
          client.release();
        }
      }
      return applied;
    },

    async upsertInstruments(list) {
      if (!list.length) return;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const i of list) {
          await client.query(
            `INSERT INTO instruments (api_symbol, name, market, forex_symbol, family, decimals, is_open, is_suspended, raw_market, raw_submarket, discovered_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
             ON CONFLICT (api_symbol) DO UPDATE SET name = EXCLUDED.name, market = EXCLUDED.market, forex_symbol = EXCLUDED.forex_symbol,
               family = EXCLUDED.family, decimals = EXCLUDED.decimals, is_open = EXCLUDED.is_open, is_suspended = EXCLUDED.is_suspended,
               raw_market = EXCLUDED.raw_market, raw_submarket = EXCLUDED.raw_submarket, discovered_at = now(), listed = true`,
            [i.apiSymbol, i.name, i.market, i.forexSymbol, i.family, i.decimals, i.isOpen, i.isSuspended, i.rawMarket, i.rawSubmarket],
          );
        }
        // A discovery run is the full list: anything absent is no longer offered.
        await client.query("UPDATE instruments SET listed = false WHERE listed AND NOT (api_symbol = ANY($1::text[]))", [list.map((i) => i.apiSymbol)]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },

    async listInstruments(market) {
      const r = await pool.query(
        `SELECT * FROM instruments ${market ? "WHERE market = $1" : ""} ORDER BY market, name`,
        market ? [market] : [],
      );
      return r.rows.map((x) => ({
        apiSymbol: x.api_symbol,
        name: x.name,
        market: x.market,
        forexSymbol: x.forex_symbol,
        family: x.family,
        decimals: x.decimals,
        isOpen: x.is_open,
        isSuspended: x.is_suspended,
        rawMarket: x.raw_market,
        rawSubmarket: x.raw_submarket,
        listed: x.listed,
        firstSeenAt: x.first_seen_at instanceof Date ? x.first_seen_at.toISOString() : String(x.first_seen_at),
      }));
    },

    async upsertCandles(symbol, timeframe, kind, provider, candles) {
      const complete = candles.filter((c) => c.complete);
      if (!complete.length) return 0;
      const values: unknown[] = [];
      const rows = complete.map((c, i) => {
        values.push(symbol, timeframe, new Date(c.time * 1000), c.open, c.high, c.low, c.close, kind, provider);
        const b = i * 9;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`;
      });
      await pool.query(
        `INSERT INTO candles (api_symbol, timeframe, ts, open, high, low, close, kind, provider) VALUES ${rows.join(",")}
         ON CONFLICT (api_symbol, timeframe, ts) DO UPDATE SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
           close = EXCLUDED.close, kind = EXCLUDED.kind, provider = EXCLUDED.provider, ingested_at = now()`,
        values,
      );
      return complete.length;
    },

    async getCandles(symbol, timeframe, limit) {
      const r = await pool.query(
        `SELECT ts, open, high, low, close, kind, ingested_at FROM (
           SELECT * FROM candles WHERE api_symbol = $1 AND timeframe = $2 ORDER BY ts DESC LIMIT $3
         ) t ORDER BY ts ASC`,
        [symbol, timeframe, limit],
      );
      const candles: Candle[] = r.rows.map((x) => ({
        time: Math.floor(new Date(x.ts).getTime() / 1000),
        open: Number(x.open),
        high: Number(x.high),
        low: Number(x.low),
        close: Number(x.close),
        complete: true,
      }));
      const last = r.rows.reduce<Date | null>((m, x) => (!m || x.ingested_at > m ? x.ingested_at : m), null);
      return { candles, kind: (r.rows[0]?.kind as SeriesKind | undefined) ?? null, lastIngestedAt: last };
    },

    async audit(actor, action, detail = {}) {
      await pool.query("INSERT INTO audit_log (actor, action, detail) VALUES ($1, $2, $3)", [actor, action, JSON.stringify(detail)]);
    },

    async saveAiMessage(m) {
      await pool.query(
        "INSERT INTO ai_messages (actor, kind, symbol, question, answer, source, model, no_trade, warnings, cited_facts) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [m.actor, m.kind, m.symbol, m.question, m.answer, m.source, m.model, m.noTrade, JSON.stringify(m.warnings), JSON.stringify(m.citedFacts)],
      );
    },

    async getRiskProfile(actor) {
      const r = await pool.query("SELECT profile FROM risk_profiles WHERE actor = $1", [actor]);
      return (r.rows[0]?.profile as Record<string, unknown> | undefined) ?? null;
    },

    async saveRiskProfile(actor, profile) {
      await pool.query(
        "INSERT INTO risk_profiles (actor, profile, updated_at) VALUES ($1, $2, now()) ON CONFLICT (actor) DO UPDATE SET profile = EXCLUDED.profile, updated_at = now()",
        [actor, JSON.stringify(profile)],
      );
    },

    async listTrades(actor, since) {
      const r = await pool.query("SELECT * FROM trades WHERE actor = $1 AND (opened_at >= $2 OR closed_at IS NULL) ORDER BY opened_at DESC", [actor, new Date(since * 1000)]);
      return r.rows.map(rowToTrade);
    },

    async addTrade(t) {
      const r = await pool.query(
        `INSERT INTO trades (actor, api_symbol, symbol, market, direction, lots, entry, stop, target, risk_amount, model_id, notes, opened_at, contract)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [t.actor, t.apiSymbol, t.symbol, t.market, t.direction, t.lots, t.entry, t.stop, t.target, t.riskAmount, t.modelId, t.notes, new Date(t.openedAt * 1000), t.contract ? JSON.stringify(t.contract) : null],
      );
      return rowToTrade(r.rows[0]);
    },

    async closeTrade(actor, id, exit, pnl, closedAt) {
      const r = await pool.query("UPDATE trades SET exit_price = $3, pnl = $4, closed_at = $5 WHERE actor = $1 AND id = $2 AND closed_at IS NULL RETURNING *", [actor, id, exit, pnl, new Date(closedAt * 1000)]);
      return r.rows[0] ? rowToTrade(r.rows[0]) : null;
    },

    async getSetting(actor, key) {
      const r = await pool.query("SELECT value FROM user_settings WHERE actor = $1 AND key = $2", [actor, key]);
      return r.rows[0]?.value ?? null;
    },

    async saveSetting(actor, key, value) {
      await pool.query(
        "INSERT INTO user_settings (actor, key, value, updated_at) VALUES ($1, $2, $3, now()) ON CONFLICT (actor, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
        [actor, key, JSON.stringify(value)],
      );
    },

    async getCache(key) {
      const r = await pool.query("SELECT value, fetched_at FROM source_cache WHERE key = $1", [key]);
      return r.rows[0] ? { value: String(r.rows[0].value), fetchedAt: epoch(r.rows[0].fetched_at)! } : null;
    },

    async saveCache(key, value, fetchedAt) {
      await pool.query(
        "INSERT INTO source_cache (key, value, fetched_at) VALUES ($1, $2, $3) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, fetched_at = EXCLUDED.fetched_at",
        [key, value, new Date(fetchedAt * 1000)],
      );
    },

    async listManualEvents(actor) {
      const r = await pool.query("SELECT * FROM manual_events WHERE actor = $1 ORDER BY event_time", [actor]);
      return r.rows.map(rowToEvent);
    },

    async addManualEvent(e) {
      const r = await pool.query(
        "INSERT INTO manual_events (actor, title, currency, impact, event_time, previous, forecast, actual, source_url, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *",
        [e.actor, e.title, e.currency, e.impact, new Date(e.time * 1000), e.previous, e.forecast, e.actual, e.sourceUrl, e.note],
      );
      return rowToEvent(r.rows[0]);
    },

    async updateManualEvent(actor, id, patch) {
      const cols = (["previous", "forecast", "actual", "note"] as const).filter((k) => patch[k] !== undefined);
      if (!cols.length) {
        const r = await pool.query("SELECT * FROM manual_events WHERE actor = $1 AND id = $2", [actor, id]);
        return r.rows[0] ? rowToEvent(r.rows[0]) : null;
      }
      const sets = cols.map((c, i) => `${c} = $${i + 3}`).join(", ");
      const r = await pool.query(`UPDATE manual_events SET ${sets} WHERE actor = $1 AND id = $2 RETURNING *`, [actor, id, ...cols.map((c) => patch[c])]);
      return r.rows[0] ? rowToEvent(r.rows[0]) : null;
    },

    async deleteManualEvent(actor, id) {
      const r = await pool.query("DELETE FROM manual_events WHERE actor = $1 AND id = $2", [actor, id]);
      return (r.rowCount ?? 0) > 0;
    },

    async addNotification(n) {
      const r = await pool.query(
        `INSERT INTO notifications (actor, dedupe_key, kind, severity, title, body, symbol, data, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (actor, dedupe_key) DO NOTHING RETURNING *`,
        [n.actor, n.dedupeKey, n.kind, n.severity, n.title, n.body, n.symbol, JSON.stringify(n.data), new Date(n.createdAt * 1000)],
      );
      return r.rows[0] ? rowToNotification(r.rows[0]) : null;
    },

    async listNotifications(actor, limit) {
      const r = await pool.query("SELECT * FROM notifications WHERE actor = $1 ORDER BY created_at DESC, id DESC LIMIT $2", [actor, limit]);
      return r.rows.map(rowToNotification);
    },

    async unreadNotifications(actor) {
      const r = await pool.query("SELECT count(*)::int AS n FROM notifications WHERE actor = $1 AND read_at IS NULL", [actor]);
      return Number(r.rows[0]?.n ?? 0);
    },

    async markNotificationsRead(actor, ids, at) {
      if (ids === "all") await pool.query("UPDATE notifications SET read_at = $2 WHERE actor = $1 AND read_at IS NULL", [actor, new Date(at * 1000)]);
      else if (ids.length) await pool.query("UPDATE notifications SET read_at = $2 WHERE actor = $1 AND read_at IS NULL AND id = ANY($3::bigint[])", [actor, new Date(at * 1000), ids]);
    },

    async listJournal(actor, since, until) {
      const r = await pool.query("SELECT * FROM trades WHERE actor = $1 AND opened_at >= $2 AND opened_at <= $3 ORDER BY opened_at DESC", [actor, new Date(since * 1000), new Date(until * 1000)]);
      if (!r.rows.length) return [];
      const shots = await pool.query("SELECT id, trade_id, media_type, bytes, caption, created_at FROM trade_screenshots WHERE actor = $1 AND trade_id = ANY($2::bigint[]) ORDER BY id", [actor, r.rows.map((x) => x.id)]);
      const metas = shots.rows.map(rowToShot);
      return r.rows.map((row) => rowToJournal(row, metas));
    },

    async updateJournal(actor, tradeId, patch) {
      const map: Record<keyof JournalEntry, string> = { planFollowed: "plan_followed", emotionBefore: "emotion_before", emotionAfter: "emotion_after", mistakes: "mistakes", lessons: "lessons", rating: "rating", tags: "tags", notes: "notes" };
      const keys = (Object.keys(map) as Array<keyof JournalEntry>).filter((k) => patch[k] !== undefined);
      const vals = keys.map((k) => (k === "mistakes" || k === "tags" ? JSON.stringify(patch[k]) : patch[k]));
      const sets = keys.map((k, i) => `${map[k]} = $${i + 3}`).join(", ");
      const r = keys.length
        ? await pool.query(`UPDATE trades SET ${sets} WHERE actor = $1 AND id = $2 RETURNING *`, [actor, tradeId, ...vals])
        : await pool.query("SELECT * FROM trades WHERE actor = $1 AND id = $2", [actor, tradeId]);
      if (!r.rows[0]) return null;
      const shots = await pool.query("SELECT id, trade_id, media_type, bytes, caption, created_at FROM trade_screenshots WHERE actor = $1 AND trade_id = $2 ORDER BY id", [actor, tradeId]);
      return rowToJournal(r.rows[0], shots.rows.map(rowToShot));
    },

    async addScreenshot(actor, tradeId, mediaType, data, caption) {
      const own = await pool.query("SELECT 1 FROM trades WHERE actor = $1 AND id = $2", [actor, tradeId]);
      if (!own.rows.length) return null;
      const r = await pool.query(
        "INSERT INTO trade_screenshots (actor, trade_id, media_type, data, bytes, caption) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, trade_id, media_type, bytes, caption, created_at",
        [actor, tradeId, mediaType, data, data.length, caption],
      );
      return rowToShot(r.rows[0]);
    },

    async getScreenshot(actor, id) {
      const r = await pool.query("SELECT media_type, data FROM trade_screenshots WHERE actor = $1 AND id = $2", [actor, id]);
      return r.rows[0] ? { mediaType: String(r.rows[0].media_type), data: r.rows[0].data as Buffer } : null;
    },

    async deleteScreenshot(actor, id) {
      const r = await pool.query("DELETE FROM trade_screenshots WHERE actor = $1 AND id = $2", [actor, id]);
      return (r.rowCount ?? 0) > 0;
    },

    async createBacktest(b) {
      const r = await pool.query("INSERT INTO backtest_runs (actor, api_symbol, market, params, status) VALUES ($1,$2,$3,$4,'queued') RETURNING *", [b.actor, b.apiSymbol, b.market, JSON.stringify(b.params)]);
      return rowToRun(r.rows[0]);
    },

    async updateBacktest(id, patch) {
      const map: Record<string, [string, (v: unknown) => unknown]> = {
        status: ["status", (v) => v],
        progress: ["progress", (v) => v],
        error: ["error", (v) => v],
        periodFrom: ["period_from", (v) => (v === null ? null : new Date((v as number) * 1000))],
        periodTo: ["period_to", (v) => (v === null ? null : new Date((v as number) * 1000))],
        report: ["report", (v) => JSON.stringify(v)],
        trades: ["trades", (v) => JSON.stringify(v)],
        notes: ["notes", (v) => JSON.stringify(v)],
        finishedAt: ["finished_at", (v) => (v === null ? null : new Date((v as number) * 1000))],
        bars: ["bars", (v) => JSON.stringify(v)],
        decimals: ["decimals", (v) => v],
      };
      const keys = Object.keys(patch).filter((k) => map[k] && (patch as Record<string, unknown>)[k] !== undefined);
      if (!keys.length) return;
      const sets = keys.map((k, i) => `${map[k]![0]} = $${i + 2}`).join(", ");
      await pool.query(`UPDATE backtest_runs SET ${sets} WHERE id = $1`, [id, ...keys.map((k) => map[k]![1]((patch as Record<string, unknown>)[k]))]);
    },

    async getBacktest(actor, id) {
      const r = await pool.query("SELECT id, actor, api_symbol, market, params, status, progress, error, period_from, period_to, report, trades, notes, drawings, created_at, finished_at FROM backtest_runs WHERE actor = $1 AND id = $2", [actor, id]);
      return r.rows[0] ? rowToRun(r.rows[0]) : null;
    },

    async getBacktestBars(actor, id) {
      const r = await pool.query("SELECT bars, decimals FROM backtest_runs WHERE actor = $1 AND id = $2", [actor, id]);
      if (!r.rows[0]) return null;
      return { bars: (r.rows[0].bars as number[][] | null) ?? [], decimals: r.rows[0].decimals === null ? null : Number(r.rows[0].decimals) };
    },

    async saveDrawings(actor, id, drawings) {
      const r = await pool.query("UPDATE backtest_runs SET drawings = $3 WHERE actor = $1 AND id = $2", [actor, id, JSON.stringify(drawings)]);
      return (r.rowCount ?? 0) > 0;
    },

    async listBacktests(actor, limit) {
      const r = await pool.query("SELECT id, actor, api_symbol, market, params, status, progress, error, period_from, period_to, report, notes, drawings, created_at, finished_at FROM backtest_runs WHERE actor = $1 ORDER BY created_at DESC, id DESC LIMIT $2", [actor, limit]);
      return r.rows.map((row) => ({ ...rowToRun(row), trades: null }));
    },

    async deleteBacktest(actor, id) {
      const r = await pool.query("DELETE FROM backtest_runs WHERE actor = $1 AND id = $2", [actor, id]);
      return (r.rowCount ?? 0) > 0;
    },

    async saveValidation(v) {
      await pool.query(
        `INSERT INTO model_validations (actor, api_symbol, model_id, verdict, detail, run_id, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (actor, api_symbol, model_id) DO UPDATE SET verdict = EXCLUDED.verdict, detail = EXCLUDED.detail, run_id = EXCLUDED.run_id, updated_at = EXCLUDED.updated_at`,
        [v.actor, v.apiSymbol, v.modelId, v.verdict, JSON.stringify(v.detail), v.runId, new Date(v.updatedAt * 1000)],
      );
    },

    async listValidations(actor, apiSymbol) {
      const r = apiSymbol
        ? await pool.query("SELECT * FROM model_validations WHERE actor = $1 AND api_symbol = $2", [actor, apiSymbol])
        : await pool.query("SELECT * FROM model_validations WHERE actor = $1 ORDER BY api_symbol, model_id", [actor]);
      return r.rows.map((row) => ({ actor: String(row.actor), apiSymbol: String(row.api_symbol), modelId: String(row.model_id), verdict: row.verdict, detail: row.detail ?? {}, runId: row.run_id === null ? null : String(row.run_id), updatedAt: epoch(row.updated_at)! }));
    },

    async getCredentials(email) {
      const r = await pool.query("SELECT password_hash, session_version FROM credentials WHERE email = $1", [email]);
      return r.rows[0] ? { passwordHash: String(r.rows[0].password_hash), sessionVersion: Number(r.rows[0].session_version) } : null;
    },

    async saveCredentials(email, passwordHash, sessionVersion) {
      await pool.query(
        "INSERT INTO credentials (email, password_hash, session_version, updated_at) VALUES ($1,$2,$3,now()) ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, session_version = EXCLUDED.session_version, updated_at = now()",
        [email, passwordHash, sessionVersion],
      );
    },

    close: () => raw.end(),
  };
}
