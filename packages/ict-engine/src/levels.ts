import { zoneOffsetMinutes } from "@ict/core";
import type { Bar, DayConvention, Detection } from "./types";

const NY = "America/New_York";

/**
 * Trading-day number for a bar.
 * - "forex-ny-17": the Forex day runs 17:00 → 17:00 New York time
 *   (daylight saving handled per date), so 17:00 NY starts the next day.
 * - "utc": calendar days in UTC (used for synthetic indices, which have
 *   no session convention).
 */
export function tradingDay(time: number, conv: DayConvention): number {
  if (conv === "utc") return Math.floor(time / 86400);
  const local = time + zoneOffsetMinutes(new Date(time * 1000), NY) * 60;
  return Math.floor((local + 7 * 3600) / 86400);
}

/** Monday-based week number for a trading day (Forex week opens Sunday 17:00 NY = Monday's trading day). */
export function tradingWeek(day: number): number {
  const weekday = (day + 3) % 7; // day 0 (1970-01-01) was a Thursday; Monday = 0
  return day - weekday;
}

/** New York wall-clock minutes since midnight for a bar. */
function nyMinutes(time: number): number {
  const local = time + zoneOffsetMinutes(new Date(time * 1000), NY) * 60;
  return Math.floor((((local % 86400) + 86400) % 86400) / 60);
}

function level(concept: Detection["concept"], price: number, tf: string, formedAt: number, confirmedAt: number, rule: string, bars: number[], explanation: string): Detection {
  return {
    id: `${concept}:${tf}:${confirmedAt}`,
    concept,
    direction: null,
    timeframe: tf,
    formedAt,
    confirmedAt,
    low: price,
    high: price,
    states: [{ state: "untouched", at: confirmedAt }],
    evidence: { rule, params: {}, bars },
    explanation,
    tags: { side: ["pdh", "pwh", "asia-high"].includes(concept) ? "buy-side" : "sell-side" },
  };
}

/**
 * Previous day / week highs and lows, and (Forex only) the Asian range
 * (20:00–00:00 New York). Built from intraday bars (1H or lower gives exact
 * boundaries; wider bars are approximate and flagged). Each level is
 * confirmed by the first bar after its period ends.
 */
export function keyLevels(bars: Bar[], conv: DayConvention, barSeconds: number, tf = "key"): Detection[] {
  const out: Detection[] = [];
  const approx = barSeconds > 3600;
  const note = approx ? " (approximate: bars wider than 1 hour)" : "";

  type Agg = { key: number; hi: number; lo: number; first: number; hiT: number; loT: number };
  let day: Agg | null = null;
  let week: Agg | null = null;
  let asia: Agg | null = null;

  const close = (a: Agg, kind: "day" | "week" | "asia", at: number) => {
    const [hc, lc, label] = kind === "day" ? (["pdh", "pdl", "previous day"] as const) : kind === "week" ? (["pwh", "pwl", "previous week"] as const) : (["asia-high", "asia-low", "Asian range"] as const);
    out.push(level(hc, a.hi, tf, a.first, at, `Highest high of the ${label}${note}`, [a.hiT], `${label[0]!.toUpperCase()}${label.slice(1)} high ${a.hi}: buy-side liquidity.`));
    out.push(level(lc, a.lo, tf, a.first, at, `Lowest low of the ${label}${note}`, [a.loT], `${label[0]!.toUpperCase()}${label.slice(1)} low ${a.lo}: sell-side liquidity.`));
  };
  const add = (a: Agg | null, key: number, b: Bar): Agg => {
    if (!a) return { key, hi: b.high, lo: b.low, first: b.time, hiT: b.time, loT: b.time };
    if (b.high > a.hi) {
      a.hi = b.high;
      a.hiT = b.time;
    }
    if (b.low < a.lo) {
      a.lo = b.low;
      a.loT = b.time;
    }
    return a;
  };

  for (const b of bars) {
    const d = tradingDay(b.time, conv);
    const w = tradingWeek(d);
    if (day && d !== day.key) {
      close(day, "day", b.time);
      day = null;
    }
    if (week && w !== week.key) {
      close(week, "week", b.time);
      week = null;
    }
    day = add(day, d, b);
    week = add(week, w, b);

    if (conv === "forex-ny-17") {
      const m = nyMinutes(b.time);
      const inAsia = m >= 20 * 60;
      if (asia && (!inAsia || d !== asia.key)) {
        close(asia, "asia", b.time);
        asia = null;
      }
      if (inAsia) asia = add(asia, d, b);
    }
  }
  return out.sort((a, b) => a.confirmedAt - b.confirmedAt || a.id.localeCompare(b.id));
}
