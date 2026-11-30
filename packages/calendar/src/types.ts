export type Impact = "high" | "medium" | "low";

export type EventCategory = "rate-decision" | "inflation" | "employment" | "growth" | "other";

/**
 * Where an event came from.
 * - official-feed: fetched just now from the publisher's own calendar file
 * - official-schedule: a date published by the central bank / agency, stored in
 *   this codebase with its source link and the day it was checked
 * - manual: added by you
 */
export type EventProvenance = "official-feed" | "official-schedule" | "manual";

export interface CalendarEvent {
  id: string;
  title: string;
  currency: string;
  country: string;
  impact: Impact;
  category: EventCategory;
  /** Release time, epoch seconds UTC. */
  time: number;
  /**
   * False when the publisher does not fix a time (e.g. the Bank of Japan announces
   * when its meeting ends). `time` is then the start of the likely window and
   * `windowEnd` its end.
   */
  timeKnown: boolean;
  windowEnd?: number;
  source: { name: string; url: string };
  provenance: EventProvenance;
  /** Values exactly as published; null when no free official source provides them. */
  previous: string | null;
  forecast: string | null;
  actual: string | null;
  note?: string;
  /** Reference month of a monthly release, "YYYY-MM" (e.g. CPI for 2026-11). */
  ref?: string;
}

/** Minutes either side of an event during which new trades are blocked. */
export interface BlackoutRule {
  minutesBefore: number;
  minutesAfter: number;
}

export type BlackoutRules = Record<Impact, BlackoutRule | null>;

export const DEFAULT_BLACKOUT: BlackoutRules = {
  high: { minutesBefore: 30, minutesAfter: 30 },
  medium: { minutesBefore: 15, minutesAfter: 15 },
  low: null,
};

export interface NewsWindow {
  eventId: string;
  title: string;
  currency: string;
  impact: Impact;
  from: number;
  to: number;
}
