/**
 * Forex session and kill-zone windows. Windows are defined in their home
 * IANA time zone (New York for ICT kill zones) and converted with the
 * platform's time-zone database, so daylight saving is handled for every
 * date. Defaults are configurable in Settings; they apply to FOREX only.
 */
export interface SessionWindow {
  id: string;
  label: string;
  kind: "session" | "killzone" | "macro";
  /** IANA zone the window is defined in. */
  zone: string;
  /** Wall-clock "HH:MM" start and end in `zone`. End may be past midnight. */
  start: string;
  end: string;
}

export const DEFAULT_FOREX_WINDOWS: readonly SessionWindow[] = [
  { id: "asia", label: "Asian session", kind: "session", zone: "Asia/Tokyo", start: "09:00", end: "18:00" },
  { id: "london", label: "London session", kind: "session", zone: "Europe/London", start: "08:00", end: "17:00" },
  { id: "newyork", label: "New York session", kind: "session", zone: "America/New_York", start: "08:00", end: "17:00" },
  { id: "kz-asia", label: "Asian kill zone", kind: "killzone", zone: "America/New_York", start: "20:00", end: "00:00" },
  { id: "kz-london", label: "London kill zone", kind: "killzone", zone: "America/New_York", start: "02:00", end: "05:00" },
  { id: "kz-ny", label: "New York AM kill zone", kind: "killzone", zone: "America/New_York", start: "07:00", end: "10:00" },
  { id: "kz-lclose", label: "London close kill zone", kind: "killzone", zone: "America/New_York", start: "10:00", end: "12:00" },
  { id: "sb-london", label: "Silver Bullet (London)", kind: "macro", zone: "America/New_York", start: "03:00", end: "04:00" },
  { id: "sb-am", label: "Silver Bullet (AM)", kind: "macro", zone: "America/New_York", start: "10:00", end: "11:00" },
  { id: "sb-pm", label: "Silver Bullet (PM)", kind: "macro", zone: "America/New_York", start: "14:00", end: "15:00" },
];

// Creating Intl formatters is expensive; one per zone is reused (backtests call this a lot).
const ZONE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function zoneParts(instant: Date, zone: string) {
  let fmt = ZONE_FORMATTERS.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    ZONE_FORMATTERS.set(zone, fmt);
  }
  const parts = Object.fromEntries(fmt.formatToParts(instant).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** Offset of `zone` from UTC at `instant`, in minutes. */
export function zoneOffsetMinutes(instant: Date, zone: string): number {
  const p = zoneParts(instant, zone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - instant.getTime()) / 60000);
}

/**
 * The UTC instant at which the wall clock in `zone` reads `hhmm` on the
 * given calendar date (year, month 1-12, day).
 */
export function zonedTimeToUtc(year: number, month: number, day: number, hhmm: string, zone: string): Date {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const guess = Date.UTC(year, month - 1, day, h, m);
  // Two passes settle the offset across DST boundaries.
  let instant = guess - zoneOffsetMinutes(new Date(guess), zone) * 60000;
  instant = guess - zoneOffsetMinutes(new Date(instant), zone) * 60000;
  return new Date(instant);
}

export interface ResolvedWindow extends SessionWindow {
  startUtc: Date;
  endUtc: Date;
}

/** Resolve a window for the calendar date (in the window's own zone). */
export function resolveWindow(w: SessionWindow, year: number, month: number, day: number): ResolvedWindow {
  const startUtc = zonedTimeToUtc(year, month, day, w.start, w.zone);
  let endUtc = zonedTimeToUtc(year, month, day, w.end, w.zone);
  if (endUtc <= startUtc) {
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    endUtc = zonedTimeToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), w.end, w.zone);
  }
  return { ...w, startUtc, endUtc };
}

/** Format an instant as HH:MM in a display zone. */
export function formatInZone(instant: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant);
}
