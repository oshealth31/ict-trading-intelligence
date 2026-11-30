import type { Candle, ValidationIssue, ValidationReport } from "./types";

/**
 * Validates and cleans a candle series. Bars that are internally impossible
 * (non-finite values, high below the body, low above it) or duplicated /
 * out of order are removed and reported. Gaps are reported as warnings:
 * markets close (Forex weekends), so a gap is information, not an error,
 * and is never filled with invented prices.
 */
/**
 * True when a gap lies entirely inside the Forex weekend close: Friday 20:00 UTC
 * to Monday 00:00 UTC (covers both the summer and winter close and open times).
 */
export function withinForexWeekend(from: number, to: number): boolean {
  const d = new Date(from * 1000);
  const day = d.getUTCDay(); // 0 Sun … 5 Fri, 6 Sat
  const daysBackToFri = (day + 2) % 7; // Fri→0, Sat→1, Sun→2, Mon→3 …
  const fri = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysBackToFri, 20) / 1000;
  const mon = fri + 52 * 3600;
  return from >= fri && to <= mon;
}

export function validateCandles(input: Candle[], secondsPerBar: number, opts: { checkAlignment?: boolean; forexWeekends?: boolean } = {}): { candles: Candle[]; report: ValidationReport } {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const out: Candle[] = [];

  input.forEach((c, i) => {
    const values = [c.open, c.high, c.low, c.close, c.time];
    if (!values.every(Number.isFinite)) {
      errors.push({ index: i, code: "non_finite", detail: "A price or time is not a finite number" });
      return;
    }
    if (c.high < Math.max(c.open, c.close)) {
      errors.push({ index: i, code: "high_below_body", detail: `high ${c.high} < max(open, close)` });
      return;
    }
    if (c.low > Math.min(c.open, c.close)) {
      errors.push({ index: i, code: "low_above_body", detail: `low ${c.low} > min(open, close)` });
      return;
    }
    const prev = out.at(-1);
    if (prev && c.time === prev.time) {
      errors.push({ index: i, code: "duplicate_time", detail: `time ${c.time} repeated` });
      return;
    }
    if (prev && c.time < prev.time) {
      errors.push({ index: i, code: "out_of_order", detail: `time ${c.time} before ${prev.time}` });
      return;
    }
    if (opts.checkAlignment && c.time % secondsPerBar !== 0) {
      warnings.push({ index: i, code: "misaligned", detail: `time ${c.time} not aligned to ${secondsPerBar}s` });
    }
    // The Forex weekend close is expected, not a data problem. For daily bars the
    // missing Saturday/Sunday bars sit between Friday and Monday opens.
    const weekendGap = opts.forexWeekends && prev && (secondsPerBar >= 86400 ? withinForexWeekend(prev.time + secondsPerBar - 4 * 3600, c.time) : withinForexWeekend(prev.time + secondsPerBar, c.time));
    if (prev && c.time - prev.time > secondsPerBar && !weekendGap) {
      const missing = Math.round((c.time - prev.time) / secondsPerBar) - 1;
      warnings.push({ index: i, code: "gap", detail: `${missing} bar(s) missing before ${new Date(c.time * 1000).toISOString()}` });
    }
    out.push(c);
  });

  return { candles: out, report: { ok: errors.length === 0, errors, warnings, removed: input.length - out.length } };
}

/** Marks bars whose period has not ended at `now` as incomplete. */
export function markCompleteness(candles: Candle[], secondsPerBar: number, now: number): Candle[] {
  return candles.map((c) => ({ ...c, complete: c.time + secondsPerBar <= now }));
}
