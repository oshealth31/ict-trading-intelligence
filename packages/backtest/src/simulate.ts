import type { Bar } from "@ict/ict-engine";
import { DEFAULT_FOREX_WINDOWS, resolveWindow } from "@ict/core";

export type Outcome = "target" | "stop" | "time" | "expired" | "missed" | "open";

export interface SimTrade {
  id: string;
  modelId: string;
  setupKey: string;
  direction: "bullish" | "bearish";
  /** Close time of the bar on which the setup was confirmed (the decision). */
  decidedAt: number;
  filledAt: number | null;
  exitAt: number | null;
  entry: number;
  stop: number;
  target: number;
  plannedRR: number | null;
  exit: number | null;
  outcome: Outcome;
  /** Result in R after costs; null when never filled. */
  r: number | null;
  barsHeld: number;
  session: string | null;
}

export interface SimRules {
  /** Round-trip cost in price units (spread + slippage), charged on every filled trade. */
  costPrice: number;
  /** Bars a limit order waits before it expires. */
  maxPendingBars: number;
  /** Bars a trade is held before a time exit at the close. */
  maxHoldBars: number;
  /** How fills are grouped: Forex sessions, or 4-hour UTC blocks for synthetics. */
  sessions: "forex" | "utc-blocks";
}

export const DEFAULT_RULES: SimRules = { costPrice: 0, maxPendingBars: 36, maxHoldBars: 288, sessions: "forex" };

/**
 * Advance one trade by one bar that closed after the decision.
 * Conservative conventions (stated in the docs):
 * - limit fill at the planned entry when the bar trades through it;
 * - stop and target in the same bar → the stop is assumed hit first;
 * - on the fill bar only the stop is checked, never the target;
 * - target reached before the order fills → "missed";
 * - order not filled within maxPendingBars → "expired".
 */
export function stepTrade(t: SimTrade, bar: Bar, barSeconds: number, rules: SimRules, pendingBars: number): SimTrade {
  if (t.outcome !== "open") return t;
  const bull = t.direction === "bullish";
  const risk = Math.abs(t.entry - t.stop);
  const close = (exit: number, outcome: Outcome): SimTrade => {
    const r = ((bull ? exit - t.entry : t.entry - exit) - rules.costPrice) / risk;
    return { ...t, exit, exitAt: bar.time + barSeconds, outcome, r: Math.round(r * 1000) / 1000 };
  };

  if (t.filledAt === null) {
    const filled = bull ? bar.low <= t.entry : bar.high >= t.entry;
    if (!filled) {
      const ranAway = bull ? bar.high >= t.target : bar.low <= t.target;
      if (ranAway) return { ...t, outcome: "missed", exitAt: bar.time + barSeconds };
      if (pendingBars + 1 >= rules.maxPendingBars) return { ...t, outcome: "expired", exitAt: bar.time + barSeconds };
      return t;
    }
    const f: SimTrade = { ...t, filledAt: bar.time, session: rules.sessions === "forex" ? sessionOf(bar.time) : utcBlock(bar.time) };
    const stopHit = bull ? bar.low <= t.stop : bar.high >= t.stop;
    return stopHit ? { ...close(t.stop, "stop"), filledAt: bar.time, session: f.session, barsHeld: 1 } : { ...f, barsHeld: 1 };
  }

  const held = t.barsHeld + 1;
  const stopHit = bull ? bar.low <= t.stop : bar.high >= t.stop;
  const tpHit = bull ? bar.high >= t.target : bar.low <= t.target;
  if (stopHit) return { ...close(t.stop, "stop"), barsHeld: held };
  if (tpHit) return { ...close(t.target, "target"), barsHeld: held };
  if (held >= rules.maxHoldBars) return { ...close(bar.close, "time"), barsHeld: held };
  return { ...t, barsHeld: held };
}

const SESSIONS = DEFAULT_FOREX_WINDOWS.filter((w) => w.kind === "session");

/** Forex session at a moment ("London", "New York", "London + New York", "Asian" or "Off-session"). */
export function sessionOf(epoch: number): string {
  const d = new Date(epoch * 1000);
  const hits = new Set<string>();
  for (const w of SESSIONS) {
    for (const off of [-1, 0]) {
      const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + off));
      const r = resolveWindow(w, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
      if (d >= r.startUtc && d < r.endUtc) hits.add(w.label.replace(" session", ""));
    }
  }
  const list = [...hits];
  return list.length ? list.join(" + ") : "Off-session";
}

/** 4-hour UTC block, e.g. "UTC 08–12" (synthetic indices have no sessions). */
export function utcBlock(epoch: number): string {
  const h = Math.floor(new Date(epoch * 1000).getUTCHours() / 4) * 4;
  const pad = (v: number) => String(v).padStart(2, "0");
  return `UTC ${pad(h)}–${pad(h + 4)}`;
}
