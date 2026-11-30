import { DEFAULT_FOREX_WINDOWS, formatInZone, resolveWindow, type SessionWindow } from "@ict/core";

export interface WindowState {
  id: string;
  label: string;
  inside: boolean;
  /** The current window if inside, otherwise the most recent one that ended. */
  start: number;
  end: number;
  /** Next start after `t` (UTC seconds). */
  nextStart: number;
}

const DATE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function datePartsInZone(t: number, zone: string): [number, number, number] {
  let f = DATE_FORMATTERS.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
    DATE_FORMATTERS.set(zone, f);
  }
  return f
    .format(new Date(t * 1000))
    .split("-")
    .map(Number) as [number, number, number];
}

function resolveFor(w: SessionWindow, t: number, dayOffset: number) {
  const [y, m, d] = datePartsInZone(t, w.zone);
  const shifted = new Date(Date.UTC(y, m - 1, d + dayOffset));
  const r = resolveWindow(w, shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
  return { start: r.startUtc.getTime() / 1000, end: r.endUtc.getTime() / 1000 };
}

/** Where time `t` sits relative to a configured window (DST-aware). */
export function windowState(id: string, t: number, windows: readonly SessionWindow[] = DEFAULT_FOREX_WINDOWS): WindowState {
  const w = windows.find((x) => x.id === id);
  if (!w) throw new Error(`Unknown window ${id}`);
  const cands = [-1, 0, 1].map((o) => resolveFor(w, t, o));
  const inside = cands.find((c) => t >= c.start && t < c.end);
  const past = cands.filter((c) => c.end <= t).at(-1)!;
  const next = cands.find((c) => c.start > t) ?? resolveFor(w, t, 2);
  const cur = inside ?? past;
  return { id, label: w.label, inside: !!inside, start: cur.start, end: cur.end, nextStart: next.start };
}

export const fmtNy = (t: number) => `${formatInZone(new Date(t * 1000), "America/New_York")} NY`;
