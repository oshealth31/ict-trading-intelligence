import { describe, expect, it } from "vitest";
import {
  activeWindow,
  attachBlsValues,
  centralBankEvents,
  currenciesOf,
  DEFAULT_BLACKOUT,
  eventsFromIcs,
  filterEvents,
  mergeEvents,
  newsWindows,
  nextWindow,
  parseBlsResponse,
  parseIcs,
  snapshotEvents,
  windowsForSymbol,
  type CalendarEvent,
} from "./index";

const utc = (iso: string) => Date.parse(iso) / 1000;

const BLS_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:empsit-2026-12",
  "DTSTART;TZID=US-Eastern:20261204T083000",
  "SUMMARY:Employment Situation for November 2026",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;TZID=America/New_York:20261210T083000",
  "SUMMARY:Consumer Price Index for Novem",
  " ber 2026",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;TZID=US-Eastern:20261210T083000",
  "SUMMARY:Real Earnings for November 2026",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20261225",
  "SUMMARY:Christmas Day",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART:20270113T133000Z",
  "SUMMARY:Consumer Price Index for December 2026",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("ICS reader", () => {
  it("unfolds lines, reads TZID / Z / all-day entries", () => {
    const ev = parseIcs(BLS_ICS, "America/New_York");
    expect(ev).toHaveLength(5);
    expect(ev[0]!.start).toBe(utc("2026-12-04T13:30:00Z")); // 08:30 EST = 13:30 UTC
    expect(ev[1]!.summary).toBe("Consumer Price Index for November 2026");
    expect(ev[3]!.allDay).toBe(true);
    expect(ev[4]!.start).toBe(utc("2027-01-13T13:30:00Z"));
  });

  it("handles daylight saving: 08:30 EDT is 12:30 UTC", () => {
    const ev = parseIcs("BEGIN:VEVENT\nDTSTART:20270604T083000\nSUMMARY:x\nEND:VEVENT", "America/New_York");
    expect(ev[0]!.start).toBe(utc("2027-06-04T12:30:00Z"));
  });
});

describe("official feeds", () => {
  it("keeps market-moving releases, drops the rest and holidays", () => {
    const ev = eventsFromIcs("bls", BLS_ICS);
    expect(ev.map((e) => e.title)).toEqual([
      "Non-farm payrolls and unemployment rate (November 2026)",
      "CPI inflation (November 2026)",
      "CPI inflation (December 2026)",
    ]);
    expect(ev.every((e) => e.impact === "high" && e.currency === "USD" && e.provenance === "official-feed")).toBe(true);
    expect(ev[0]!.ref).toBe("2026-11");
    expect(ev.every((e) => e.forecast === null)).toBe(true);
  });

  it("rates BEA advance GDP high and later estimates medium", () => {
    const ics = "BEGIN:VEVENT\nDTSTART:20270128T083000\nSUMMARY:GDP (Advance Estimate), 4th Quarter and Year 2026\nEND:VEVENT\nBEGIN:VEVENT\nDTSTART:20270225T083000\nSUMMARY:GDP (Second Estimate), 4th Quarter and Year 2026\nEND:VEVENT";
    const ev = eventsFromIcs("bea", ics);
    expect(ev.map((e) => [e.title, e.impact])).toEqual([
      ["GDP advance estimate (Q4 2026)", "high"],
      ["GDP second estimate (Q4 2026)", "medium"],
    ]);
  });

  it("snapshot uses the same parser, is labelled as a stored schedule, and ids match the live feed", () => {
    const snap = snapshotEvents("bls");
    expect(snap.length).toBeGreaterThan(20);
    expect(snap.every((e) => e.provenance === "official-schedule")).toBe(true);
    const live = eventsFromIcs("bls", BLS_ICS);
    expect(snap.find((e) => e.id === live[0]!.id)?.title).toBe(live[0]!.title);
    // Merging live over snapshot replaces, never duplicates.
    const merged = mergeEvents(snap, live);
    expect(merged.filter((e) => e.time === live[0]!.time && e.category === "employment")).toHaveLength(1);
    expect(merged.find((e) => e.id === live[0]!.id)!.provenance).toBe("official-feed");
  });
});

describe("central bank schedules", () => {
  const ev = centralBankEvents();
  it("converts local announcement times to UTC", () => {
    expect(ev.find((e) => e.id === "fomc-2026-12-09")!.time).toBe(utc("2026-12-09T19:00:00Z")); // 14:00 EST
    expect(ev.find((e) => e.id === "fomc-2027-06-09")!.time).toBe(utc("2027-06-09T18:00:00Z")); // 14:00 EDT
    expect(ev.find((e) => e.id === "ecb-2027-02-04")!.time).toBe(utc("2027-02-04T13:15:00Z"));
    expect(ev.find((e) => e.id === "boe-2027-06-17")!.time).toBe(utc("2027-06-17T11:00:00Z")); // 12:00 BST
  });
  it("marks the Bank of Japan as having no fixed time, with a window", () => {
    const boj = ev.find((e) => e.id === "boj-2027-01-22")!;
    expect(boj.timeKnown).toBe(false);
    expect(boj.time).toBe(utc("2027-01-22T00:00:00Z"));
    expect(boj.windowEnd).toBe(utc("2027-01-22T06:00:00Z"));
  });
  it("does not list the strategy-only October 2027 FOMC meeting", () => {
    expect(ev.some((e) => e.id === "fomc-2027-10-27")).toBe(false);
  });
});

describe("blackout windows", () => {
  const events = mergeEvents(centralBankEvents(), eventsFromIcs("bls", BLS_ICS));
  const windows = newsWindows(events, DEFAULT_BLACKOUT);

  it("applies impact rules and covers unknown-time windows fully", () => {
    const nfp = windows.find((w) => w.title.startsWith("Non-farm"))!;
    expect(nfp.from).toBe(utc("2026-12-04T13:00:00Z"));
    expect(nfp.to).toBe(utc("2026-12-04T14:00:00Z"));
    const boj = windows.find((w) => w.eventId === "boj-2027-01-22")!;
    expect(boj.to).toBe(utc("2027-01-22T06:30:00Z"));
  });

  it("filters by the symbol's currencies", () => {
    expect(currenciesOf("EUR/GBP")).toEqual(["EUR", "GBP"]);
    const eg = windowsForSymbol(windows, "EUR/GBP");
    expect(eg.every((w) => w.currency === "EUR" || w.currency === "GBP")).toBe(true);
    expect(eg.some((w) => w.title.startsWith("Non-farm"))).toBe(false);
    expect(windowsForSymbol(windows, "EUR/USD").some((w) => w.title.startsWith("Non-farm"))).toBe(true);
  });

  it("finds the active and next window", () => {
    const eu = windowsForSymbol(windows, "EUR/USD");
    expect(activeWindow(eu, utc("2026-12-04T13:20:00Z"))?.title).toMatch(/Non-farm/);
    expect(activeWindow(eu, utc("2026-12-04T15:00:00Z"))).toBeUndefined();
    expect(nextWindow(eu, utc("2026-12-04T15:00:00Z"))?.title).toMatch(/FOMC/);
  });

  it("can turn off a level", () => {
    expect(newsWindows(events, { ...DEFAULT_BLACKOUT, high: null })).toHaveLength(0);
  });
});

describe("filtering", () => {
  it("by range, currency and minimum impact", () => {
    const all = mergeEvents(centralBankEvents(), snapshotEvents("bls"), snapshotEvents("bea"));
    const dec = filterEvents(all, { from: utc("2026-12-01T00:00:00Z"), to: utc("2026-12-31T23:59:59Z"), currencies: ["USD"], minImpact: "high" });
    expect(dec.map((e) => e.title)).toEqual([
      "Non-farm payrolls and unemployment rate (November 2026)",
      "FOMC rate decision",
      "CPI inflation (November 2026)",
      "PPI (November 2026)",
    ]);
  });
});

describe("BLS published values", () => {
  const resp = {
    status: "REQUEST_SUCCEEDED",
    Results: {
      series: [
        { seriesID: "CES0000000001", data: [{ year: "2026", period: "M11", value: "160150" }, { year: "2026", period: "M10", value: "160000" }, { year: "2026", period: "M09", value: "159880" }, { year: "2026", period: "M13", value: "1" }] },
        { seriesID: "LNS14000000", data: [{ year: "2026", period: "M11", value: "4.4" }, { year: "2026", period: "M10", value: "4.3" }] },
        { seriesID: "CUSR0000SA0", data: [{ year: "2026", period: "M10", value: "330.0" }, { year: "2026", period: "M09", value: "329.34" }] },
      ],
    },
  };
  const data = parseBlsResponse(resp);
  const events = eventsFromIcs("bls", BLS_ICS);

  it("attaches previous and actual, computed values say so, forecast stays empty", () => {
    const out = attachBlsValues(events, data);
    const nfp = out[0]!;
    expect(nfp.actual).toBe("+150K payrolls, 4.4% unemployment");
    expect(nfp.previous).toBe("+120K payrolls, 4.3% unemployment");
    expect(nfp.forecast).toBeNull();
    expect(nfp.note).toMatch(/computed/);
    const cpi = out[1]!;
    expect(cpi.previous).toBe("+0.2% m/m");
    expect(cpi.actual).toBeNull(); // November not published yet
  });

  it("ignores failed or malformed responses", () => {
    expect(parseBlsResponse({ status: "REQUEST_NOT_PROCESSED" })).toEqual({});
    expect(parseBlsResponse(null)).toEqual({});
    const out = attachBlsValues(events, parseBlsResponse({ status: "REQUEST_SUCCEEDED", Results: { series: [{ seriesID: "LNS14000000", data: [{ year: "2026", period: "M11", value: "-" }] }] } }));
    expect(out[0]!.actual).toBeNull();
  });

  it("leaves non-BLS events alone", () => {
    const fake: CalendarEvent = { ...events[0]!, id: "manual-1" };
    expect(attachBlsValues([fake], data)[0]).toBe(fake);
  });
});
