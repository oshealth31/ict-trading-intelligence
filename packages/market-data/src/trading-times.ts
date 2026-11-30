/**
 * Trading hours from the public `trading_times` call (verified 2026-11-30 to
 * answer without an account). Times are GMT "HH:MM:SS"; a closed day is
 * written "--". Used to tell a closed market apart from missing data.
 */

export interface SymbolHours {
  symbol: string;
  name: string;
  /** Pairs of [open, close] seconds after midnight GMT. */
  sessions: Array<[number, number]>;
  /** Three-letter day names, e.g. ["Mon", "Tue"]. */
  days: string[];
}

export type TradingHours = Record<string, SymbolHours>;

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function secondsOf(hms: string): number | null {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(hms.trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

interface RawSymbol {
  name?: string;
  symbol?: string;
  underlying_symbol?: string;
  times?: { open?: string[]; close?: string[] };
  trading_days?: string[];
}

/** Parses a trading_times response. Unreadable entries are skipped, never guessed. */
export function parseTradingTimes(msg: unknown): TradingHours {
  const out: TradingHours = {};
  const markets = (msg as { trading_times?: { markets?: Array<{ submarkets?: Array<{ symbols?: RawSymbol[] }> }> } })?.trading_times?.markets ?? [];
  for (const m of markets) {
    for (const sm of m.submarkets ?? []) {
      for (const s of sm.symbols ?? []) {
        const symbol = s.underlying_symbol ?? s.symbol;
        if (!symbol) continue;
        const opens = s.times?.open ?? [];
        const closes = s.times?.close ?? [];
        const sessions: Array<[number, number]> = [];
        for (let i = 0; i < Math.min(opens.length, closes.length); i++) {
          const o = secondsOf(opens[i]!);
          const c = secondsOf(closes[i]!);
          if (o !== null && c !== null) sessions.push([o, c]);
        }
        out[symbol] = { symbol, name: s.name ?? symbol, sessions, days: (s.trading_days ?? []).filter((d) => DAY.includes(d)) };
      }
    }
  }
  return out;
}

/**
 * Whether the symbol trades at this moment. Unknown symbols return null
 * (no hours on record), so callers fall back to plain gap reporting.
 */
export function isOpenAt(hours: TradingHours, symbol: string, epoch: number): boolean | null {
  const h = hours[symbol];
  if (!h) return null;
  const d = new Date(epoch * 1000);
  if (h.days.length && !h.days.includes(DAY[d.getUTCDay()]!)) return false;
  if (!h.sessions.length) return false;
  const sec = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  // A session that runs past midnight (close < open) wraps around.
  return h.sessions.some(([o, c]) => (c >= o ? sec >= o && sec <= c : sec >= o || sec <= c));
}

/** Short human description, e.g. "Mon–Fri, 00:00–23:59 GMT". */
export function describeHours(h: SymbolHours): string {
  const days = h.days.length === 7 ? "Every day" : h.days.join(", ");
  const fmt = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
  const times = h.sessions.length ? h.sessions.map(([o, c]) => `${fmt(o)}–${fmt(c)}`).join(", ") + " GMT" : "closed today";
  return `${days}, ${times}`;
}
