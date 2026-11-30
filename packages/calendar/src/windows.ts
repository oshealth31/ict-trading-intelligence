import { FOREX_INSTRUMENTS } from "@ict/core";
import type { BlackoutRules, CalendarEvent, NewsWindow } from "./types";

/** Currencies a symbol is exposed to (EUR/USD → EUR, USD; XAU/USD → XAU, USD). */
export function currenciesOf(symbol: string): string[] {
  const spec = FOREX_INSTRUMENTS.find((i) => i.symbol === symbol);
  return spec ? [spec.base, spec.quote] : [];
}

/** Blackout window for each event the rules cover. Unknown-time events cover their whole window. */
export function newsWindows(events: CalendarEvent[], rules: BlackoutRules): NewsWindow[] {
  const out: NewsWindow[] = [];
  for (const e of events) {
    const r = rules[e.impact];
    if (!r) continue;
    const end = e.timeKnown ? e.time : (e.windowEnd ?? e.time);
    out.push({ eventId: e.id, title: e.title, currency: e.currency, impact: e.impact, from: e.time - r.minutesBefore * 60, to: end + r.minutesAfter * 60 });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Windows that matter for one symbol: any event in either of its currencies. */
export function windowsForSymbol(windows: NewsWindow[], symbol: string): NewsWindow[] {
  const ccys = currenciesOf(symbol);
  return windows.filter((w) => ccys.includes(w.currency));
}

export function activeWindow(windows: NewsWindow[], now: number): NewsWindow | undefined {
  return windows.find((w) => now >= w.from && now <= w.to);
}

export function nextWindow(windows: NewsWindow[], now: number): NewsWindow | undefined {
  return windows.find((w) => w.from > now);
}
