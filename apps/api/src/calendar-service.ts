import {
  attachBlsValues,
  BLS_API_URL,
  BLS_SERIES,
  centralBankEvents,
  DEFAULT_BLACKOUT,
  eventsFromIcs,
  FEEDS,
  mergeEvents,
  newsWindows,
  parseBlsResponse,
  SCHEDULES_CHECKED_ON,
  SNAPSHOT_CHECKED_ON,
  snapshotEvents,
  type BlackoutRules,
  type BlsData,
  type CalendarEvent,
  type FeedKey,
  type Impact,
} from "@ict/calendar";
import type { NewsContext } from "@ict/risk";
import type { ManualEvent, Store } from "./db";

export type SourceState = "live" | "cached" | "snapshot" | "schedule" | "unavailable";

export interface SourceStatus {
  key: string;
  name: string;
  url: string;
  state: SourceState;
  /** Epoch seconds of the copy in use (null for stored schedules). */
  fetchedAt: number | null;
  detail: string;
}

export interface CalendarDeps {
  store: Store;
  fetch?: typeof fetch;
  now?: () => number;
  /** Re-download the official calendar files after this long. */
  feedMaxAgeMs?: number;
  /** BLS values: the keyless API allows 25 requests a day, so once a day. */
  valuesMaxAgeMs?: number;
  /** After a failed download, wait this long before trying again. */
  retryAfterMs?: number;
  /** Added to the User-Agent; official data sites ask automated clients for a contact. */
  contactEmail?: string;
}

/** Identifies the app to the agencies, as their access policies ask. */
const USER_AGENT = "ict-trading-intelligence/0.8 (+https://github.com/oshealth31/ict-trading-intelligence)";

const IMPACTS: Impact[] = ["high", "medium", "low"];

export function validateBlackout(input: unknown): { ok: true; rules: BlackoutRules } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "Send blackout rules for high, medium and low impact." };
  const out = {} as BlackoutRules;
  for (const k of IMPACTS) {
    const v = (input as Record<string, unknown>)[k];
    if (v === null || v === undefined || v === false) {
      out[k] = null;
      continue;
    }
    const r = v as Record<string, unknown>;
    const before = Number(r.minutesBefore);
    const after = Number(r.minutesAfter);
    if (!Number.isInteger(before) || !Number.isInteger(after) || before < 0 || after < 0 || before > 720 || after > 720) {
      return { ok: false, error: `${k}: minutes before and after must be whole numbers from 0 to 720.` };
    }
    out[k] = { minutesBefore: before, minutesAfter: after };
  }
  return { ok: true, rules: out };
}

function manualToEvent(m: ManualEvent): CalendarEvent {
  return {
    id: `manual-${m.id}`,
    title: m.title,
    currency: m.currency,
    country: "",
    impact: m.impact,
    category: "other",
    time: m.time,
    timeKnown: true,
    source: { name: "Added by you", url: m.sourceUrl ?? "" },
    provenance: "manual",
    previous: m.previous,
    forecast: m.forecast,
    actual: m.actual,
    ...(m.note ? { note: m.note } : {}),
  };
}

export function createCalendarService(deps: CalendarDeps) {
  const now = deps.now ?? (() => Date.now());
  const nowS = () => Math.floor(now() / 1000);
  const doFetch = deps.fetch ?? fetch;
  const feedMaxAge = deps.feedMaxAgeMs ?? 6 * 3600_000;
  const valuesMaxAge = deps.valuesMaxAgeMs ?? 24 * 3600_000;
  const retryAfter = deps.retryAfterMs ?? 15 * 60_000;

  const lastAttempt = new Map<string, number>();
  const lastError = new Map<string, string>();
  const inflight = new Map<string, Promise<void>>();

  async function download(url: string, init?: RequestInit): Promise<string> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    try {
      const ua = deps.contactEmail ? `${USER_AGENT.slice(0, -1)}; ${deps.contactEmail})` : USER_AGENT;
      const res = await doFetch(url, { ...init, headers: { "User-Agent": ua, Accept: "text/calendar, application/json, */*", ...(init?.headers ?? {}) }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  /** Refresh a cached source if it is old, at most once per retry interval, one request at a time. */
  async function refresh(key: string, maxAge: number, get: () => Promise<string>, valid: (text: string) => boolean) {
    const cached = await deps.store.getCache(key);
    if (cached && now() - cached.fetchedAt * 1000 < maxAge) return;
    if (now() - (lastAttempt.get(key) ?? 0) < retryAfter) return;
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      lastAttempt.set(key, now());
      try {
        const text = await get();
        if (!valid(text)) throw new Error("the file did not contain any recognised releases");
        await deps.store.saveCache(key, text, nowS());
        lastError.delete(key);
      } catch (e) {
        lastError.set(key, e instanceof Error ? (e.name === "AbortError" ? "timed out" : e.message) : String(e));
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  }

  async function feed(key: FeedKey): Promise<{ events: CalendarEvent[]; status: SourceStatus }> {
    const f = FEEDS[key];
    await refresh(`feed:${key}`, feedMaxAge, () => download(f.url), (t) => /BEGIN:VEVENT/.test(t) && eventsFromIcs(key, t).length > 0);
    const cached = await deps.store.getCache(`feed:${key}`);
    const err = lastError.get(`feed:${key}`);
    if (cached) {
      const fresh = now() - cached.fetchedAt * 1000 < feedMaxAge;
      return {
        events: eventsFromIcs(key, cached.value),
        status: {
          key,
          name: f.name,
          url: f.page,
          state: fresh ? "live" : "cached",
          fetchedAt: cached.fetchedAt,
          detail: fresh ? "Official calendar file, downloaded from the agency." : `Last downloaded copy. Refresh failed${err ? `: ${err}` : ""}.`,
        },
      };
    }
    return {
      events: snapshotEvents(key),
      status: {
        key,
        name: f.name,
        url: f.page,
        state: "snapshot",
        fetchedAt: null,
        detail: `Calendar file could not be downloaded${err ? ` (${err})` : ""}. Showing release dates copied from the agency's schedule on ${SNAPSHOT_CHECKED_ON}; check the source for changes.`,
      },
    };
  }

  async function blsValues(): Promise<{ data: BlsData; status: SourceStatus }> {
    const key = "values:bls";
    const year = new Date(now()).getUTCFullYear();
    await refresh(
      key,
      valuesMaxAge,
      () => download(BLS_API_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seriesid: Object.values(BLS_SERIES), startyear: String(year - 1), endyear: String(year) }) }),
      (t) => {
        try {
          return Object.keys(parseBlsResponse(JSON.parse(t))).length > 0;
        } catch {
          return false;
        }
      },
    );
    const cached = await deps.store.getCache(key);
    const err = lastError.get(key);
    const base = { key: "bls-values", name: "BLS Public Data API (published values)", url: "https://www.bls.gov/developers/" };
    if (!cached) return { data: {}, status: { ...base, state: "unavailable", fetchedAt: null, detail: `Previous/actual values unavailable${err ? ` (${err})` : ""}.` } };
    return {
      data: parseBlsResponse(JSON.parse(cached.value)),
      status: { ...base, state: now() - cached.fetchedAt * 1000 < valuesMaxAge ? "live" : "cached", fetchedAt: cached.fetchedAt, detail: "Published payrolls, unemployment rate and CPI. BLS makes new values available about a day after release." },
    };
  }

  async function getRules(actor: string): Promise<BlackoutRules> {
    const saved = await deps.store.getSetting(actor, "blackout");
    const v = saved ? validateBlackout(saved) : null;
    return v?.ok ? v.rules : DEFAULT_BLACKOUT;
  }

  async function all(actor: string): Promise<{ events: CalendarEvent[]; sources: SourceStatus[] }> {
    const [bls, bea, values, manual] = await Promise.all([feed("bls"), feed("bea"), blsValues(), deps.store.listManualEvents(actor)]);
    const banks: SourceStatus = {
      key: "central-banks",
      name: "Central bank schedules (Fed, ECB, BoE, BoJ)",
      url: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
      state: "schedule",
      fetchedAt: null,
      detail: `Decision dates published by each bank, checked on ${SCHEDULES_CHECKED_ON}. Each event links to its bank's page.`,
    };
    const events = mergeEvents(centralBankEvents(), attachBlsValues(bls.events, values.data), bea.events, manual.map(manualToEvent));
    return { events, sources: [banks, bls.status, bea.status, values.status] };
  }

  /** Blackout windows for the risk engine. Any failure is reported as "not connected", never as clear. */
  async function newsContext(actor: string): Promise<NewsContext> {
    try {
      const [{ events }, rules] = await Promise.all([all(actor), getRules(actor)]);
      const t = nowS();
      return { connected: true, windows: newsWindows(events.filter((e) => e.time > t - 2 * 86400 && e.time < t + 14 * 86400), rules) };
    } catch {
      return { connected: false, windows: [] };
    }
  }

  return { all, getRules, newsContext };
}

export type CalendarService = ReturnType<typeof createCalendarService>;
