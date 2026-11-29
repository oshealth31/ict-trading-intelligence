import { dailyToMonthly, dailyToWeekly } from "./aggregate";
import type { Candle } from "./types";

/** Builds a W or M series from daily candles. */
export function aggregatedFrom(daily: Candle[], timeframe: string, now: number): Candle[] {
  if (timeframe === "W") return dailyToWeekly(daily, now);
  if (timeframe === "M") return dailyToMonthly(daily, now);
  throw new Error(`Cannot aggregate to ${timeframe}`);
}
