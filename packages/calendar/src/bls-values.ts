import type { CalendarEvent } from "./types";

/**
 * Published values from the free BLS Public Data API v1 (no key; 25 requests a
 * day, so the server asks once a day at most). BLS notes a one-day lag between
 * publication and API availability, so "actual" can appear the day after the
 * release. Forecasts (consensus) are not published by any free official source,
 * so the system never shows one.
 */
export const BLS_API_URL = "https://api.bls.gov/publicAPI/v1/timeseries/data/";

export const BLS_SERIES = {
  payrolls: "CES0000000001", // Total nonfarm employment, thousands, seasonally adjusted
  unemployment: "LNS14000000", // Unemployment rate, %, seasonally adjusted
  cpi: "CUSR0000SA0", // CPI-U all items index, seasonally adjusted
} as const;

export interface BlsPoint {
  /** "YYYY-MM" */
  month: string;
  value: number;
}

export type BlsData = Partial<Record<keyof typeof BLS_SERIES, BlsPoint[]>>;

interface ApiResponse {
  status?: string;
  Results?: { series?: Array<{ seriesID: string; data: Array<{ year: string; period: string; value: string }> }> };
}

/** Read the API response. Anything malformed is dropped rather than guessed. */
export function parseBlsResponse(json: unknown): BlsData {
  const r = json as ApiResponse;
  if (r?.status !== "REQUEST_SUCCEEDED" || !r.Results?.series) return {};
  const out: BlsData = {};
  for (const [key, id] of Object.entries(BLS_SERIES) as Array<[keyof typeof BLS_SERIES, string]>) {
    const series = r.Results.series.find((x) => x.seriesID === id);
    if (!series) continue;
    out[key] = series.data
      .filter((d) => /^M(0[1-9]|1[0-2])$/.test(d.period) && Number.isFinite(Number(d.value)) && d.value.trim() !== "" && d.value !== "-")
      .map((d) => ({ month: `${d.year}-${d.period.slice(1)}`, value: Number(d.value) }))
      .sort((a, b) => a.month.localeCompare(b.month));
  }
  return out;
}

function prevMonth(m: string): string {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
}

const at = (pts: BlsPoint[] | undefined, m: string) => pts?.find((p) => p.month === m)?.value;

function payrollChange(d: BlsData, m: string): string | null {
  const a = at(d.payrolls, m);
  const b = at(d.payrolls, prevMonth(m));
  if (a === undefined || b === undefined) return null;
  const k = Math.round(a - b);
  return `${k >= 0 ? "+" : ""}${k}K payrolls`;
}

function unemployment(d: BlsData, m: string): string | null {
  const v = at(d.unemployment, m);
  return v === undefined ? null : `${v.toFixed(1)}% unemployment`;
}

function cpiMoM(d: BlsData, m: string): string | null {
  const a = at(d.cpi, m);
  const b = at(d.cpi, prevMonth(m));
  if (a === undefined || b === undefined || b === 0) return null;
  const pct = ((a - b) / b) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% m/m`;
}

function join(...parts: Array<string | null>): string | null {
  const xs = parts.filter((p): p is string => p !== null);
  return xs.length ? xs.join(", ") : null;
}

/**
 * Attach previous and actual values to the BLS events they belong to. Payroll
 * change and CPI m/m are computed from the published levels, and say so.
 */
export function attachBlsValues(events: CalendarEvent[], d: BlsData): CalendarEvent[] {
  return events.map((e) => {
    if (!e.ref || !e.id.startsWith("bls-")) return e;
    const isNfp = e.category === "employment" && /payrolls/i.test(e.title);
    const isCpi = /^CPI/.test(e.title);
    if (!isNfp && !isCpi) return e;
    const cur = e.ref;
    const prev = prevMonth(cur);
    const value = (m: string) => (isNfp ? join(payrollChange(d, m), unemployment(d, m)) : cpiMoM(d, m));
    const previous = value(prev);
    const actual = value(cur);
    if (previous === null && actual === null) return e;
    const computed = isNfp ? "Payroll change is computed from the BLS employment levels." : "CPI m/m is computed from the seasonally adjusted index; the official rounded figure can differ by 0.1.";
    return { ...e, previous, actual, note: [e.note, computed].filter(Boolean).join(" ") };
  });
}
