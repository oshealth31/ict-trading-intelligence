import { zonedTimeToUtc } from "@ict/core";
import type { CalendarEvent } from "./types";

/**
 * Central-bank decision dates as published by each bank. These change rarely,
 * so they live in code with the page they came from and the day they were
 * checked. Update this file when a bank publishes a new year or moves a date.
 * Nothing here is a forecast: only the scheduled date and time.
 */
export const SCHEDULES_CHECKED_ON = "2026-11-30";

const s = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return { y, m, d };
};

interface Bank {
  key: string;
  title: string;
  currency: string;
  country: string;
  zone: string;
  /** Local announcement time; null when the bank does not fix one. */
  hhmm: string | null;
  source: { name: string; url: string };
  dates: string[];
  note?: string;
}

const BANKS: Bank[] = [
  {
    key: "fomc",
    title: "FOMC rate decision",
    currency: "USD",
    country: "US",
    zone: "America/New_York",
    hhmm: "14:00",
    source: { name: "Federal Reserve", url: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm" },
    // 2027 per the Fed's revised schedule of 12 Nov 2026. The 26–27 Oct 2027 meeting
    // is strategy-only with no policy decision, so it is not listed.
    dates: ["2026-12-09", "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28", "2027-09-15", "2027-11-17"],
    note: "Statement at 2:00 p.m. ET; the Chair's press conference follows at 2:30 p.m.",
  },
  {
    key: "ecb",
    title: "ECB monetary policy decision",
    currency: "EUR",
    country: "EU",
    zone: "Europe/Berlin",
    hhmm: "14:15",
    source: { name: "European Central Bank", url: "https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html" },
    dates: ["2026-12-17", "2027-02-04", "2027-03-18", "2027-04-29", "2027-06-10", "2027-07-22", "2027-09-09", "2027-10-28", "2027-12-16"],
    note: "Decision on day 2 of the meeting at 14:15 CET; press conference at 14:45.",
  },
  {
    key: "boe",
    title: "Bank of England Bank Rate decision",
    currency: "GBP",
    country: "GB",
    zone: "Europe/London",
    hhmm: "12:00",
    source: { name: "Bank of England", url: "https://www.bankofengland.co.uk/news/2026/september/mpc-dates-for-2027" },
    dates: ["2026-12-17", "2027-02-04", "2027-03-18", "2027-04-29", "2027-06-17", "2027-07-29", "2027-09-16", "2027-11-04", "2027-12-16"],
  },
  {
    key: "boj",
    title: "Bank of Japan policy decision",
    currency: "JPY",
    country: "JP",
    zone: "Asia/Tokyo",
    hhmm: null,
    source: { name: "Bank of Japan", url: "https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm" },
    // Day 2 of each 2027 meeting (BoJ schedule published 31 Jul 2026).
    dates: ["2027-01-22", "2027-03-18", "2027-04-28", "2027-06-11", "2027-07-22", "2027-09-22", "2027-10-29", "2027-12-17"],
    note: "The BoJ announces when the meeting ends, with no fixed time. The window shown (09:00–15:00 JST) is where announcements usually fall.",
  },
];

export function centralBankEvents(): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const b of BANKS) {
    for (const iso of b.dates) {
      const { y, m, d } = s(iso);
      const time = Math.floor(zonedTimeToUtc(y, m, d, b.hhmm ?? "09:00", b.zone).getTime() / 1000);
      out.push({
        id: `${b.key}-${iso}`,
        title: b.title,
        currency: b.currency,
        country: b.country,
        impact: "high",
        category: "rate-decision",
        time,
        timeKnown: b.hhmm !== null,
        ...(b.hhmm === null ? { windowEnd: Math.floor(zonedTimeToUtc(y, m, d, "15:00", b.zone).getTime() / 1000) } : {}),
        source: b.source,
        provenance: "official-schedule",
        previous: null,
        forecast: null,
        actual: null,
        ...(b.note ? { note: b.note } : {}),
      });
    }
  }
  return out;
}
