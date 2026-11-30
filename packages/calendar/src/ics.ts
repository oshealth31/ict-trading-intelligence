import { zonedTimeToUtc } from "@ict/core";

export interface IcsEvent {
  uid: string | null;
  summary: string;
  /** Epoch seconds UTC; null for all-day entries (holidays). */
  start: number | null;
  allDay: boolean;
  url: string | null;
}

/** Windows-style and legacy TZIDs some US agencies use. */
const TZID_ALIASES: Record<string, string> = {
  "US-Eastern": "America/New_York",
  "US/Eastern": "America/New_York",
  "Eastern Standard Time": "America/New_York",
  EST: "America/New_York",
  EST5EDT: "America/New_York",
};

function unfold(text: string): string[] {
  // RFC 5545: a line starting with a space or tab continues the previous one.
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

function unescape(v: string): string {
  return v.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
}

function parseStart(params: string, value: string, defaultZone: string): { start: number | null; allDay: boolean } {
  if (/VALUE=DATE(?!-)/i.test(params) || /^\d{8}$/.test(value)) return { start: null, allDay: true };
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(value);
  if (!m) return { start: null, allDay: false };
  const [, y, mo, d, h, mi, , z] = m;
  if (z) return { start: Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!) / 1000, allDay: false };
  const tzid = /TZID=("?)([^;:"]+)\1/i.exec(params)?.[2];
  const zone = tzid ? (TZID_ALIASES[tzid] ?? tzid) : defaultZone;
  try {
    return { start: zonedTimeToUtc(+y!, +mo!, +d!, `${h}:${mi}`, zone).getTime() / 1000, allDay: false };
  } catch {
    // Unknown zone name: fall back to the feed's documented zone rather than guess.
    return { start: zonedTimeToUtc(+y!, +mo!, +d!, `${h}:${mi}`, defaultZone).getTime() / 1000, allDay: false };
  }
}

/**
 * Minimal iCalendar reader: VEVENT blocks with SUMMARY, DTSTART, UID and URL.
 * Floating times (no TZID, no Z) are read in `defaultZone`, the zone the
 * publisher states for its calendar.
 */
export function parseIcs(text: string, defaultZone: string): IcsEvent[] {
  const out: IcsEvent[] = [];
  let cur: Partial<IcsEvent> | null = null;
  for (const line of unfold(text)) {
    if (/^BEGIN:VEVENT/i.test(line)) cur = { uid: null, url: null };
    else if (/^END:VEVENT/i.test(line)) {
      if (cur?.summary !== undefined && cur.start !== undefined) out.push(cur as IcsEvent);
      cur = null;
    } else if (cur) {
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const head = line.slice(0, idx);
      const value = line.slice(idx + 1).trim();
      const [name, ...rest] = head.split(";");
      const params = rest.join(";");
      switch (name!.toUpperCase()) {
        case "SUMMARY":
          cur.summary = unescape(value);
          break;
        case "DTSTART": {
          const r = parseStart(params, value, defaultZone);
          cur.start = r.start;
          cur.allDay = r.allDay;
          break;
        }
        case "UID":
          cur.uid = value;
          break;
        case "URL":
          cur.url = value;
          break;
      }
    }
  }
  return out;
}
