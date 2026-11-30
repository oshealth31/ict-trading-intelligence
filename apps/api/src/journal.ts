import { groupStats, sessionOf, stats, type Stats } from "@ict/backtest";
import type { JournalEntry, JournalTrade } from "./db";

export const EMOTIONS = ["Calm", "Confident", "Patient", "Anxious", "Fearful", "Greedy", "Frustrated", "Impatient", "Tired", "Overconfident"] as const;

export const MISTAKES = [
  "Entered before confirmation",
  "Chased price",
  "Moved stop further away",
  "Closed too early",
  "Oversized position",
  "Ignored news window",
  "Revenge trade",
  "Traded outside my plan",
  "Ignored higher-timeframe bias",
  "No stop loss",
] as const;

export type JournalPatch = Partial<JournalEntry>;

const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v.trim() : undefined);

/** Validate a journal update. Custom emotions and mistakes are allowed, short and plain. */
export function validateJournal(b: Record<string, unknown>): { ok: true; patch: JournalPatch } | { ok: false; error: string } {
  const patch: JournalPatch = {};
  if (b.planFollowed !== undefined) {
    if (b.planFollowed !== null && typeof b.planFollowed !== "boolean") return { ok: false, error: "planFollowed must be true, false or null." };
    patch.planFollowed = b.planFollowed as boolean | null;
  }
  for (const k of ["emotionBefore", "emotionAfter"] as const) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === "") patch[k] = null;
    else {
      const v = str(b[k], 40);
      if (!v) return { ok: false, error: `${k} must be up to 40 characters.` };
      patch[k] = v;
    }
  }
  for (const k of ["mistakes", "tags"] as const) {
    if (b[k] === undefined) continue;
    const arr = b[k];
    if (!Array.isArray(arr) || arr.length > 12 || arr.some((x) => typeof x !== "string" || !x.trim() || x.length > 60)) return { ok: false, error: `${k}: up to 12 entries of up to 60 characters.` };
    patch[k] = [...new Set((arr as string[]).map((x) => x.trim()))];
  }
  if (b.lessons !== undefined) {
    const v = typeof b.lessons === "string" && b.lessons.length <= 4000 ? b.lessons : undefined;
    if (v === undefined) return { ok: false, error: "lessons must be up to 4,000 characters." };
    patch.lessons = v;
  }
  if (b.notes !== undefined) {
    const v = typeof b.notes === "string" && b.notes.length <= 4000 ? b.notes : undefined;
    if (v === undefined) return { ok: false, error: "notes must be up to 4,000 characters." };
    patch.notes = v;
  }
  if (b.rating !== undefined) {
    if (b.rating !== null && !(Number.isInteger(b.rating) && (b.rating as number) >= 1 && (b.rating as number) <= 5)) return { ok: false, error: "rating must be 1 to 5." };
    patch.rating = b.rating as number | null;
  }
  return { ok: true, patch };
}

export interface JournalStats {
  overall: Stats;
  /** Closed trades with a known risk amount, used for R. */
  closedTrades: number;
  openTrades: number;
  byModel: Array<{ key: string; stats: Stats }>;
  bySession: Array<{ key: string; stats: Stats }>;
  byWeekday: Array<{ key: string; stats: Stats }>;
  byPlan: Array<{ key: string; stats: Stats }>;
  byMistake: Array<{ key: string; stats: Stats }>;
  byEmotion: Array<{ key: string; stats: Stats }>;
  /** Share of journaled trades where the plan was followed. */
  planFollowedRate: number | null;
  journaled: number;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function journalStats(trades: JournalTrade[], zone: string, modelNames: Record<string, string>): JournalStats {
  const closed = trades
    .filter((t) => t.closedAt !== null && t.pnl !== null && t.riskAmount > 0)
    .map((t) => ({ ...t, time: t.closedAt!, r: Math.round((t.pnl! / t.riskAmount) * 1000) / 1000 }));
  const weekday = (epoch: number) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long" }).format(new Date(epoch * 1000));
  const journaled = trades.filter((t) => t.journal.planFollowed !== null || t.journal.emotionBefore || t.journal.mistakes.length || t.journal.lessons || t.journal.rating);
  const planKnown = trades.filter((t) => t.journal.planFollowed !== null);
  const byWeekday = groupStats(closed, (t) => weekday(t.openedAt)).sort((a, b) => WEEKDAYS.indexOf(a.key) - WEEKDAYS.indexOf(b.key));
  return {
    overall: stats(closed),
    closedTrades: closed.length,
    openTrades: trades.filter((t) => t.closedAt === null).length,
    byModel: groupStats(closed, (t) => (t.modelId ? (modelNames[t.modelId] ?? t.modelId) : "No model")),
    bySession: groupStats(closed, (t) => (t.market === "forex" ? sessionOf(t.openedAt) : "Synthetic")),
    byWeekday,
    byPlan: groupStats(closed, (t) => (t.journal.planFollowed === null ? "Not recorded" : t.journal.planFollowed ? "Plan followed" : "Plan not followed")),
    byMistake: groupStats(closed, (t) => (t.journal.mistakes.length ? t.journal.mistakes : ["No mistakes recorded"])),
    byEmotion: groupStats(closed, (t) => t.journal.emotionBefore ?? "Not recorded"),
    planFollowedRate: planKnown.length ? Math.round((planKnown.filter((t) => t.journal.planFollowed).length / planKnown.length) * 1000) / 1000 : null,
    journaled: journaled.length,
  };
}
