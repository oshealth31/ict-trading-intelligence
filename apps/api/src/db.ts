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
  close(): Promise<void>;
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

export function createPgStore(connectionString: string): Store {
  const pool = new pg.Pool({ connectionString, max: 5 });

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
               raw_market = EXCLUDED.raw_market, raw_submarket = EXCLUDED.raw_submarket, discovered_at = now()`,
            [i.apiSymbol, i.name, i.market, i.forexSymbol, i.family, i.decimals, i.isOpen, i.isSuspended, i.rawMarket, i.rawSubmarket],
          );
        }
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

    close: () => pool.end(),
  };
}
