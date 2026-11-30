/**
 * Performance statistics in R (multiples of the amount risked). Used for
 * backtests and for the journal, so both are measured the same way.
 */

export interface RTrade {
  /** Exit (or close) time, epoch seconds. Orders trades chronologically. */
  time: number;
  r: number;
}

export interface Stats {
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  /** Average R per trade. */
  expectancyR: number | null;
  totalR: number;
  /** Gross win ÷ gross loss; null with no losing trades. */
  profitFactor: number | null;
  maxDrawdownR: number;
  maxConsecutiveLosses: number;
  /** 95% confidence interval of the expectancy (normal approximation); null below 2 trades. */
  expectancyCi95: [number, number] | null;
}

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

export function stats(input: RTrade[]): Stats {
  const ts = [...input].sort((a, b) => a.time - b.time);
  const n = ts.length;
  const wins = ts.filter((t) => t.r > 0);
  const losses = ts.filter((t) => t.r < 0);
  const totalR = ts.reduce((s, t) => s + t.r, 0);
  const grossWin = wins.reduce((s, t) => s + t.r, 0);
  const grossLoss = -losses.reduce((s, t) => s + t.r, 0);

  let peak = 0;
  let eq = 0;
  let dd = 0;
  let streak = 0;
  let maxStreak = 0;
  for (const t of ts) {
    eq += t.r;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
    streak = t.r < 0 ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }

  const mean = n ? totalR / n : null;
  let ci: [number, number] | null = null;
  if (n >= 2 && mean !== null) {
    const sd = Math.sqrt(ts.reduce((s, t) => s + (t.r - mean) ** 2, 0) / (n - 1));
    const half = (1.96 * sd) / Math.sqrt(n);
    ci = [round(mean - half), round(mean + half)];
  }

  return {
    trades: n,
    wins: wins.length,
    losses: losses.length,
    breakeven: n - wins.length - losses.length,
    winRate: n ? round(wins.length / n, 4) : null,
    avgWinR: wins.length ? round(grossWin / wins.length) : null,
    avgLossR: losses.length ? round(-grossLoss / losses.length) : null,
    expectancyR: mean === null ? null : round(mean),
    totalR: round(totalR),
    profitFactor: grossLoss > 0 ? round(grossWin / grossLoss) : null,
    maxDrawdownR: round(dd),
    maxConsecutiveLosses: maxStreak,
    expectancyCi95: ci,
  };
}

export function equityCurve(input: RTrade[]): Array<{ time: number; equityR: number }> {
  let eq = 0;
  return [...input].sort((a, b) => a.time - b.time).map((t) => ({ time: t.time, equityR: round((eq += t.r)) }));
}

export function groupStats<T extends RTrade>(trades: T[], key: (t: T) => string | string[] | null): Array<{ key: string; stats: Stats }> {
  const groups = new Map<string, T[]>();
  for (const t of trades) {
    const k = key(t);
    for (const g of Array.isArray(k) ? k : k === null ? [] : [k]) groups.set(g, [...(groups.get(g) ?? []), t]);
  }
  return [...groups.entries()].map(([k, list]) => ({ key: k, stats: stats(list) })).sort((a, b) => b.stats.trades - a.stats.trades);
}

export type Verdict = "validated" | "inconclusive" | "negative" | "insufficient";

export interface Validation {
  verdict: Verdict;
  trades: number;
  expectancyR: number | null;
  ciLow: number | null;
  outOfSampleExpectancyR: number | null;
  reason: string;
}

export const MIN_TRADES_FOR_VALIDATION = 30;

/**
 * A model counts as statistically validated on an instrument only when:
 * 1. at least 30 closed trades,
 * 2. the lower bound of the 95% confidence interval of expectancy is above 0,
 * 3. the most recent 30% of trades (held out) also has positive expectancy.
 * Validated means "had a measurable edge on this past data". It is not a forecast.
 */
export function validate(trades: RTrade[]): Validation {
  const s = stats(trades);
  const sorted = [...trades].sort((a, b) => a.time - b.time);
  const cut = Math.floor(sorted.length * 0.7);
  const oos = sorted.length >= MIN_TRADES_FOR_VALIDATION ? stats(sorted.slice(cut)).expectancyR : null;
  const base = { trades: s.trades, expectancyR: s.expectancyR, ciLow: s.expectancyCi95?.[0] ?? null, outOfSampleExpectancyR: oos };
  if (s.trades < MIN_TRADES_FOR_VALIDATION) return { ...base, verdict: "insufficient", reason: `${s.trades} closed trade${s.trades === 1 ? "" : "s"}; at least ${MIN_TRADES_FOR_VALIDATION} are needed before any conclusion.` };
  if ((s.expectancyR ?? 0) <= 0) return { ...base, verdict: "negative", reason: `Average result ${s.expectancyR}R per trade: no edge on this data.` };
  if ((base.ciLow ?? 0) > 0 && (oos ?? 0) > 0) return { ...base, verdict: "validated", reason: `Positive expectancy (${s.expectancyR}R, 95% CI from ${base.ciLow}R) that held in the most recent 30% of trades (${oos}R). Past results only.` };
  return { ...base, verdict: "inconclusive", reason: (base.ciLow ?? 0) <= 0 ? `Positive on average (${s.expectancyR}R) but the 95% interval includes zero (from ${base.ciLow}R): could be chance.` : `Positive overall but the most recent 30% of trades averaged ${oos}R.` };
}
