import { zonedTimeToUtc } from "@ict/core";
import { parseIcs } from "./ics";
import type { CalendarEvent, EventCategory, Impact, EventProvenance } from "./types";

/** Official, free calendar files published by US statistical agencies (US Government works). */
export const FEEDS = {
  bls: {
    name: "U.S. Bureau of Labor Statistics",
    url: "https://www.bls.gov/schedule/news_release/bls.ics",
    page: "https://www.bls.gov/schedule/",
    zone: "America/New_York",
  },
  bea: {
    name: "U.S. Bureau of Economic Analysis",
    url: "https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics",
    page: "https://www.bea.gov/news/schedule",
    zone: "America/New_York",
  },
} as const;

export type FeedKey = keyof typeof FEEDS;

interface Rule {
  test: RegExp;
  title: (summary: string) => string;
  impact: (summary: string) => Impact;
  category: EventCategory;
  page: string;
}

const period = (summary: string) => summary.replace(/^.*?(?:\bfor\b|,)\s*/i, "").trim();

const RULES: Record<FeedKey, Rule[]> = {
  bls: [
    { test: /^Employment Situation/i, title: (x) => `Non-farm payrolls and unemployment rate (${period(x)})`, impact: () => "high", category: "employment", page: "https://www.bls.gov/schedule/news_release/empsit.htm" },
    { test: /^Consumer Price Index/i, title: (x) => `CPI inflation (${period(x)})`, impact: () => "high", category: "inflation", page: "https://www.bls.gov/schedule/news_release/cpi.htm" },
    { test: /^Producer Price Index/i, title: (x) => `PPI (${period(x)})`, impact: () => "high", category: "inflation", page: "https://www.bls.gov/schedule/news_release/ppi.htm" },
    { test: /^Job Openings and Labor Turnover Survey/i, title: (x) => `JOLTS job openings (${period(x)})`, impact: () => "medium", category: "employment", page: "https://www.bls.gov/schedule/news_release/jolts.htm" },
    { test: /^Employment Cost Index/i, title: (x) => `Employment Cost Index (${period(x)})`, impact: () => "medium", category: "employment", page: "https://www.bls.gov/schedule/news_release/eci.htm" },
    { test: /^U\.S\. Import and Export Price Indexes/i, title: (x) => `Import and export prices (${period(x)})`, impact: () => "low", category: "inflation", page: "https://www.bls.gov/schedule/news_release/ximpim.htm" },
  ],
  bea: [
    {
      test: /^GDP \(/i,
      title: (x) => {
        const est = /\((Advance|Second|Third) Estimate\)/i.exec(x)?.[1] ?? "";
        const q = /(\d)(?:st|nd|rd|th) Quarter(?: and Year)? (\d{4})/i.exec(x);
        return `GDP ${est.toLowerCase()} estimate${q ? ` (Q${q[1]} ${q[2]})` : ""}`.replace("  ", " ");
      },
      impact: (x) => (/Advance/i.test(x) ? "high" : "medium"),
      category: "growth",
      page: "https://www.bea.gov/data/gdp/gross-domestic-product",
    },
    { test: /^Personal Income and Outlays/i, title: (x) => `Personal income and outlays, incl. PCE prices (${period(x)})`, impact: () => "high", category: "inflation", page: "https://www.bea.gov/data/income-saving/personal-income" },
    { test: /^U\.S\. International Trade in Goods and Services/i, title: (x) => `Trade balance (${period(x)})`, impact: () => "low", category: "growth", page: "https://www.bea.gov/data/intl-trade-investment/international-trade-goods-and-services" },
  ],
};

/** Keep only the market-relevant releases and turn them into calendar events. */
export function eventsFromIcs(feed: FeedKey, text: string, provenance: EventProvenance = "official-feed"): CalendarEvent[] {
  const f = FEEDS[feed];
  const out: CalendarEvent[] = [];
  for (const e of parseIcs(text, f.zone)) {
    if (e.allDay || e.start === null) continue;
    const idx = RULES[feed].findIndex((r) => r.test.test(e.summary));
    if (idx < 0) continue;
    const rule = RULES[feed][idx]!;
    out.push({
      // Stable across the live file and the stored snapshot (titles differ slightly).
      id: `${feed}-${idx}-${e.start}`,
      title: rule.title(e.summary),
      currency: "USD",
      country: "US",
      impact: rule.impact(e.summary),
      category: rule.category,
      time: e.start,
      timeKnown: true,
      source: { name: f.name, url: rule.page },
      provenance,
      previous: null,
      forecast: null,
      actual: null,
      ...(refMonth(e.summary) ? { ref: refMonth(e.summary)! } : {}),
    });
  }
  return out;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function refMonth(summary: string): string | null {
  const m = /\b(January|February|March|April|May|June|July|August|September|October|November|December) (\d{4})\b/i.exec(summary);
  if (!m) return null;
  return `${m[2]}-${String(MONTHS.indexOf(m[1]!.toLowerCase()) + 1).padStart(2, "0")}`;
}

/**
 * Stored copy of release dates read from the agencies' own schedule pages on
 * the date below, used only when the live calendar file cannot be fetched.
 * Times are 08:30 Eastern. Labelled "official-schedule", never "official-feed".
 */
export const SNAPSHOT_CHECKED_ON = "2026-11-30";

const SNAPSHOT: Record<FeedKey, Array<[string, string]>> = {
  bls: [
    ...["2026-12-04|November 2026", "2027-01-08|December 2026", "2027-02-05|January 2027", "2027-03-05|February 2027", "2027-04-02|March 2027", "2027-05-07|April 2027", "2027-06-04|May 2027", "2027-07-02|June 2027", "2027-08-06|July 2027", "2027-09-03|August 2027", "2027-10-08|September 2027", "2027-11-05|October 2027", "2027-12-03|November 2027"].map(
      (x) => [x.split("|")[0]!, `Employment Situation for ${x.split("|")[1]}`] as [string, string],
    ),
    ...["2026-12-10|November 2026", "2027-01-13|December 2026", "2027-02-11|January 2027", "2027-03-10|February 2027", "2027-04-13|March 2027", "2027-06-10|May 2027", "2027-07-14|June 2027", "2027-08-11|July 2027", "2027-11-10|October 2027", "2027-12-10|November 2027"].map(
      (x) => [x.split("|")[0]!, `Consumer Price Index for ${x.split("|")[1]}`] as [string, string],
    ),
    ...["2026-12-15|November 2026", "2027-01-14|December 2026", "2027-02-12|January 2027", "2027-03-12|February 2027", "2027-06-11|May 2027"].map(
      (x) => [x.split("|")[0]!, `Producer Price Index for ${x.split("|")[1]}`] as [string, string],
    ),
  ],
  bea: [
    ["2026-12-23", "GDP (Third Estimate), 3rd Quarter 2026"],
    ["2027-01-28", "GDP (Advance Estimate), 4th Quarter and Year 2026"],
    ["2027-02-25", "GDP (Second Estimate), 4th Quarter and Year 2026"],
    ["2027-03-31", "GDP (Third Estimate), 4th Quarter and Year 2026"],
    ["2027-04-29", "GDP (Advance Estimate), 1st Quarter 2027"],
    ["2027-05-27", "GDP (Second Estimate), 1st Quarter 2027"],
    ["2027-06-25", "GDP (Third Estimate), 1st Quarter 2027"],
    ["2027-07-29", "GDP (Advance Estimate), 2nd Quarter 2027"],
    ["2027-08-25", "GDP (Second Estimate), 2nd Quarter 2027"],
    ["2027-09-30", "GDP (Third Estimate), 2nd Quarter 2027"],
    ["2027-10-28", "GDP (Advance Estimate), 3rd Quarter 2027"],
    ["2027-11-24", "GDP (Second Estimate), 3rd Quarter 2027"],
    ["2027-12-22", "GDP (Third Estimate), 3rd Quarter 2027"],
  ],
};

/** Build an ICS document from the snapshot so it goes through exactly the same parser. */
export function snapshotEvents(feed: FeedKey): CalendarEvent[] {
  const lines = ["BEGIN:VCALENDAR"];
  for (const [iso, summary] of SNAPSHOT[feed]) {
    const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
    const t = zonedTimeToUtc(y, m, d, "08:30", FEEDS[feed].zone);
    const stamp = t.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    lines.push("BEGIN:VEVENT", `DTSTART:${stamp}`, `SUMMARY:${summary}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return eventsFromIcs(feed, lines.join("\n"), "official-schedule");
}
