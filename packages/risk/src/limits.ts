import Decimal from "decimal.js";
import { FOREX_INSTRUMENTS, zoneOffsetMinutes } from "@ict/core";

export interface RiskProfile {
  accountCurrency: string;
  balance: number;
  /** Default risk per trade (%). Conservative default 0.5%. */
  riskPct: number;
  /** Hard cap on risk per trade (%), whatever is requested. */
  maxRiskPct: number;
  maxDailyLossPct: number;
  maxWeeklyLossPct: number;
  maxTradesPerDay: number;
  minRR: number;
  /** Minutes to wait after a losing trade before a new one (revenge-trading guard). */
  cooldownMinutes: number;
  /** Losing trades in a row (today) that end trading for the day. */
  maxConsecutiveLosses: number;
  /** Maximum combined open risk that is exposed to the same currency in the same direction (%). */
  maxCorrelatedRiskPct: number;
  /** Time zone that defines "today" and "this week" for limits. */
  timezone: string;
}

export const DEFAULT_PROFILE: RiskProfile = {
  accountCurrency: "USD",
  balance: 10000,
  riskPct: 0.5,
  maxRiskPct: 2,
  maxDailyLossPct: 2,
  maxWeeklyLossPct: 5,
  maxTradesPerDay: 3,
  minRR: 2,
  cooldownMinutes: 30,
  maxConsecutiveLosses: 2,
  maxCorrelatedRiskPct: 1.5,
  timezone: "Africa/Gaborone",
};

export interface TradeRecord {
  id: string;
  symbol: string;
  market: "forex" | "deriv";
  direction: "long" | "short";
  openedAt: number;
  closedAt: number | null;
  /** Money at risk when opened (account currency). */
  riskAmount: number;
  /** Realised P&L (account currency); null while open. */
  pnl: number | null;
}

export interface Proposal {
  symbol: string;
  market: "forex" | "deriv";
  direction: "long" | "short";
  riskAmount: number;
  rr: number | null;
}

export type CheckResult = "pass" | "fail" | "warn";

export interface RiskCheck {
  id: string;
  label: string;
  result: CheckResult;
  detail: string;
}

export interface RiskEvaluation {
  allowed: boolean;
  checks: RiskCheck[];
  summary: RiskSummary;
}

export interface RiskSummary {
  todayPnl: number;
  weekPnl: number;
  tradesToday: number;
  openRisk: number;
  dailyLossLimit: number;
  weeklyLossLimit: number;
  /** Remaining loss allowed today before the limit (never negative). */
  dailyRoom: number;
  consecutiveLossesToday: number;
  lastLossAt: number | null;
}

/** Local midnight (in `zone`) of the day containing t, as epoch seconds. */
export function localDayStart(t: number, zone: string): number {
  const off = zoneOffsetMinutes(new Date(t * 1000), zone) * 60;
  const local = t + off;
  const start = local - (((local % 86400) + 86400) % 86400);
  return start - zoneOffsetMinutes(new Date((start - off) * 1000), zone) * 60;
}

/** Local Monday 00:00 of the week containing t. */
export function localWeekStart(t: number, zone: string): number {
  const day = localDayStart(t, zone);
  const off = zoneOffsetMinutes(new Date(day * 1000), zone) * 60;
  const weekday = (Math.floor((day + off) / 86400) + 3) % 7; // Monday = 0
  return localDayStart(day - weekday * 86400 + 3600 * 12, zone);
}

export function summarise(profile: RiskProfile, trades: TradeRecord[], now: number): RiskSummary {
  const dayStart = localDayStart(now, profile.timezone);
  const weekStart = localWeekStart(now, profile.timezone);
  const closed = trades.filter((t) => t.closedAt !== null && t.pnl !== null);
  const sum = (xs: TradeRecord[]) => xs.reduce((s, t) => s.plus(t.pnl ?? 0), new Decimal(0));
  const today = closed.filter((t) => t.closedAt! >= dayStart);
  const todayPnl = sum(today);
  const weekPnl = sum(closed.filter((t) => t.closedAt! >= weekStart));
  const openRisk = trades.filter((t) => t.closedAt === null).reduce((s, t) => s.plus(t.riskAmount), new Decimal(0));
  const dailyLimit = new Decimal(profile.balance).mul(profile.maxDailyLossPct).div(100);
  const weeklyLimit = new Decimal(profile.balance).mul(profile.maxWeeklyLossPct).div(100);
  let streak = 0;
  for (const t of [...today].sort((a, b) => b.closedAt! - a.closedAt!)) {
    if ((t.pnl ?? 0) < 0) streak++;
    else break;
  }
  const lastLoss = closed.filter((t) => (t.pnl ?? 0) < 0).sort((a, b) => b.closedAt! - a.closedAt!)[0];
  const loss = Decimal.max(0, todayPnl.neg());
  return {
    todayPnl: todayPnl.toDecimalPlaces(2).toNumber(),
    weekPnl: weekPnl.toDecimalPlaces(2).toNumber(),
    tradesToday: trades.filter((t) => t.openedAt >= dayStart).length,
    openRisk: openRisk.toDecimalPlaces(2).toNumber(),
    dailyLossLimit: dailyLimit.toDecimalPlaces(2).toNumber(),
    weeklyLossLimit: weeklyLimit.toDecimalPlaces(2).toNumber(),
    dailyRoom: Decimal.max(0, dailyLimit.minus(loss).minus(openRisk)).toDecimalPlaces(2).toNumber(),
    consecutiveLossesToday: streak,
    lastLossAt: lastLoss?.closedAt ?? null,
  };
}

/** Currency exposure of a position: long EUR/USD = +EUR, −USD. */
function exposure(symbol: string, direction: "long" | "short"): Array<{ ccy: string; sign: 1 | -1 }> {
  const spec = FOREX_INSTRUMENTS.find((i) => i.symbol === symbol);
  if (!spec) return [];
  const s = direction === "long" ? 1 : -1;
  return [
    { ccy: spec.base, sign: s as 1 | -1 },
    { ccy: spec.quote, sign: -s as 1 | -1 },
  ];
}

/**
 * Every protection the system applies before a trade may be recommended.
 * Any "fail" blocks the recommendation; "warn" is shown but does not block.
 * News windows come from the economic calendar; `connected: false` means the
 * calendar could not be loaded, which is shown as a warning, never as "clear".
 */
export interface NewsContext {
  connected: boolean;
  /** Blackout windows; those with a currency only apply to symbols exposed to it. */
  windows: Array<{ title: string; currency?: string; from: number; to: number }>;
}

export function evaluate(profile: RiskProfile, trades: TradeRecord[], proposal: Proposal, now: number, news: NewsContext = { connected: false, windows: [] }): RiskEvaluation {
  const s = summarise(profile, trades, now);
  const checks: RiskCheck[] = [];
  const pct = (v: number) => new Decimal(v).div(profile.balance).mul(100).toDecimalPlaces(2).toNumber();
  const money = (v: number) => `${profile.accountCurrency} ${v.toFixed(2)}`;

  const reqPct = pct(proposal.riskAmount);
  checks.push(
    reqPct <= profile.maxRiskPct
      ? { id: "size", label: "Position size within limit", result: "pass", detail: `Risk ${money(proposal.riskAmount)} = ${reqPct}% (cap ${profile.maxRiskPct}%).` }
      : { id: "size", label: "Position size within limit", result: "fail", detail: `Risk ${reqPct}% exceeds the ${profile.maxRiskPct}% cap per trade.` },
  );

  checks.push(
    proposal.rr === null
      ? { id: "rr", label: `Reward-to-risk ≥ ${profile.minRR}`, result: "fail", detail: "No valid target, so reward-to-risk cannot be measured." }
      : proposal.rr >= profile.minRR
        ? { id: "rr", label: `Reward-to-risk ≥ ${profile.minRR}`, result: "pass", detail: `1 : ${proposal.rr}.` }
        : { id: "rr", label: `Reward-to-risk ≥ ${profile.minRR}`, result: "fail", detail: `1 : ${proposal.rr} is below your minimum.` },
  );

  const lossToday = Math.max(0, -s.todayPnl);
  const wouldRisk = lossToday + s.openRisk + proposal.riskAmount;
  checks.push(
    wouldRisk <= s.dailyLossLimit
      ? { id: "daily", label: "Daily loss limit", result: "pass", detail: `Worst case today ${money(wouldRisk)} of ${money(s.dailyLossLimit)} allowed.` }
      : { id: "daily", label: "Daily loss limit", result: "fail", detail: `If this trade loses, today's loss (incl. open risk) would be ${money(wouldRisk)}, over the ${money(s.dailyLossLimit)} limit.` },
  );

  const lossWeek = Math.max(0, -s.weekPnl);
  const wouldWeek = lossWeek + s.openRisk + proposal.riskAmount;
  checks.push(
    wouldWeek <= s.weeklyLossLimit
      ? { id: "weekly", label: "Weekly loss limit", result: "pass", detail: `Worst case this week ${money(wouldWeek)} of ${money(s.weeklyLossLimit)}.` }
      : { id: "weekly", label: "Weekly loss limit", result: "fail", detail: `Worst case this week ${money(wouldWeek)} would exceed ${money(s.weeklyLossLimit)}.` },
  );

  checks.push(
    s.tradesToday < profile.maxTradesPerDay
      ? { id: "count", label: "Overtrading guard", result: "pass", detail: `${s.tradesToday} of ${profile.maxTradesPerDay} trades used today.` }
      : { id: "count", label: "Overtrading guard", result: "fail", detail: `Daily maximum of ${profile.maxTradesPerDay} trades reached.` },
  );

  const sinceLoss = s.lastLossAt === null ? Infinity : (now - s.lastLossAt) / 60;
  checks.push(
    sinceLoss >= profile.cooldownMinutes
      ? { id: "cooldown", label: "Revenge-trading cooldown", result: "pass", detail: s.lastLossAt === null ? "No recent loss." : `Last loss ${Math.floor(sinceLoss)} min ago.` }
      : { id: "cooldown", label: "Revenge-trading cooldown", result: "fail", detail: `Last loss was ${Math.floor(sinceLoss)} min ago. Wait ${Math.ceil(profile.cooldownMinutes - sinceLoss)} more minutes.` },
  );

  checks.push(
    s.consecutiveLossesToday < profile.maxConsecutiveLosses
      ? { id: "streak", label: "Losing-streak stop", result: "pass", detail: `${s.consecutiveLossesToday} loss(es) in a row today.` }
      : { id: "streak", label: "Losing-streak stop", result: "fail", detail: `${s.consecutiveLossesToday} losses in a row today: no more trades until tomorrow.` },
  );

  // Correlation: open risk already pointing the same way on a shared currency.
  if (proposal.market === "forex") {
    const mine = exposure(proposal.symbol, proposal.direction);
    let shared = new Decimal(0);
    const overlaps: string[] = [];
    for (const t of trades.filter((x) => x.closedAt === null && x.market === "forex")) {
      const theirs = exposure(t.symbol, t.direction);
      const common = mine.filter((m) => theirs.some((o) => o.ccy === m.ccy && o.sign === m.sign));
      if (common.length) {
        shared = shared.plus(t.riskAmount);
        overlaps.push(`${t.symbol} ${t.direction} (${common.map((c) => `${c.sign > 0 ? "long" : "short"} ${c.ccy}`).join(", ")})`);
      }
    }
    const total = pct(shared.plus(proposal.riskAmount).toNumber());
    checks.push(
      !overlaps.length
        ? { id: "correlation", label: "Correlated positions", result: "pass", detail: "No open position shares this currency exposure." }
        : total <= profile.maxCorrelatedRiskPct
          ? { id: "correlation", label: "Correlated positions", result: "warn", detail: `Shares exposure with ${overlaps.join("; ")}. Combined ${total}% (limit ${profile.maxCorrelatedRiskPct}%).` }
          : { id: "correlation", label: "Correlated positions", result: "fail", detail: `Combined exposure with ${overlaps.join("; ")} would be ${total}%, over the ${profile.maxCorrelatedRiskPct}% limit.` },
    );
  }

  const ccys = exposure(proposal.symbol, proposal.direction).map((e) => e.ccy);
  const relevant = news.windows.filter((w) => !w.currency || ccys.includes(w.currency)).sort((a, b) => a.from - b.from);
  const inNews = relevant.find((n) => now >= n.from && now <= n.to);
  const soon = relevant.find((n) => n.from > now && n.from - now <= 3600);
  const mins = (t: number) => Math.max(1, Math.round((t - now) / 60));
  checks.push(
    proposal.market === "deriv"
      ? { id: "news", label: "News window", result: "pass", detail: "Not applicable to synthetic indices." }
      : !news.connected
        ? { id: "news", label: "News window", result: "warn", detail: "Economic calendar unavailable right now: news windows are not checked. Check the calendar yourself before trading." }
        : inNews
          ? { id: "news", label: "News window", result: "fail", detail: `Inside the blackout for ${inNews.title}${inNews.currency ? ` (${inNews.currency})` : ""}; it ends in ${mins(inNews.to)} min.` }
          : soon
            ? { id: "news", label: "News window", result: "warn", detail: `Blackout for ${soon.title}${soon.currency ? ` (${soon.currency})` : ""} starts in ${mins(soon.from)} min. A trade opened now would be live through the release.` }
            : { id: "news", label: "News window", result: "pass", detail: `No blackout for ${ccys.join("/")} now or in the next hour.` },
  );

  return { allowed: checks.every((c) => c.result !== "fail"), checks, summary: s };
}
