import type { CalendarEvent, Impact } from "./types";

const RANK: Record<Impact, number> = { high: 3, medium: 2, low: 1 };

/** Merge sources, newest-source-wins on equal id, then sort by time. */
export function mergeEvents(...lists: CalendarEvent[][]): CalendarEvent[] {
  const byId = new Map<string, CalendarEvent>();
  for (const list of lists) for (const e of list) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => a.time - b.time || RANK[b.impact] - RANK[a.impact]);
}

export interface CalendarQuery {
  from: number;
  to: number;
  currencies?: string[];
  minImpact?: Impact;
}

export function filterEvents(events: CalendarEvent[], q: CalendarQuery): CalendarEvent[] {
  const min = RANK[q.minImpact ?? "low"];
  return events.filter((e) => {
    const end = e.timeKnown ? e.time : (e.windowEnd ?? e.time);
    return end >= q.from && e.time <= q.to && RANK[e.impact] >= min && (!q.currencies?.length || q.currencies.includes(e.currency));
  });
}
