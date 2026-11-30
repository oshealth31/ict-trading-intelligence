import { FOREX_INSTRUMENTS } from "@ict/core";
import { apiSymbolFromForex, forexSymbolFromApi } from "@ict/market-data";
import { DEFAULT_PROFILE, evaluate, positionSize, ratesNeeded, summarise, tradePnl, SizingError, type Rates, type RiskEvaluation, type NewsContext, type RiskProfile, type SizeResult, type TradeRecord } from "@ict/risk";
import type { ModelResult } from "@ict/ict-models";
import type { Store, StoredTrade } from "./db";
import type { SeriesResult } from "./series";

type Loader = (symbol: string, tf: string, count: number) => Promise<SeriesResult>;

const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD"];

/** Validates a profile update; returns an error message or the merged profile. */
export function validateProfile(input: Record<string, unknown>, current: RiskProfile): { ok: true; profile: RiskProfile } | { ok: false; error: string } {
  const p: RiskProfile = { ...current };
  const num = (k: keyof RiskProfile, min: number, max: number) => {
    if (input[k] === undefined) return null;
    const v = Number(input[k]);
    if (!Number.isFinite(v) || v < min || v > max) return `${k} must be between ${min} and ${max}.`;
    (p as unknown as Record<string, unknown>)[k] = v;
    return null;
  };
  const errors = [
    num("balance", 1, 1e9),
    num("riskPct", 0.01, 5),
    num("maxRiskPct", 0.01, 10),
    num("maxDailyLossPct", 0.1, 20),
    num("maxWeeklyLossPct", 0.1, 50),
    num("maxTradesPerDay", 1, 50),
    num("minRR", 0.5, 10),
    num("cooldownMinutes", 0, 1440),
    num("maxConsecutiveLosses", 1, 20),
    num("maxCorrelatedRiskPct", 0.1, 20),
  ].filter(Boolean);
  if (input.accountCurrency !== undefined) {
    if (!CURRENCIES.includes(String(input.accountCurrency))) errors.push(`accountCurrency must be one of ${CURRENCIES.join(", ")}.`);
    else p.accountCurrency = String(input.accountCurrency);
  }
  if (input.timezone !== undefined) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: String(input.timezone) });
      p.timezone = String(input.timezone);
    } catch {
      errors.push("timezone must be a valid IANA time zone.");
    }
  }
  p.maxTradesPerDay = Math.round(p.maxTradesPerDay);
  p.maxConsecutiveLosses = Math.round(p.maxConsecutiveLosses);
  if (p.riskPct > p.maxRiskPct) errors.push("riskPct cannot exceed maxRiskPct.");
  if (p.maxWeeklyLossPct < p.maxDailyLossPct) errors.push("maxWeeklyLossPct cannot be below maxDailyLossPct.");
  return errors.length ? { ok: false, error: errors.join(" ") } : { ok: true, profile: p };
}

export function createRiskService(store: Store, load: Loader, now: () => number = () => Date.now(), news: (actor: string) => Promise<NewsContext> = async () => ({ connected: false, windows: [] })) {
  const nowS = () => Math.floor(now() / 1000);

  async function getProfile(actor: string): Promise<RiskProfile> {
    const saved = await store.getRiskProfile(actor);
    return { ...DEFAULT_PROFILE, ...(saved as Partial<RiskProfile> | null) };
  }

  /** Latest closes of the pairs needed for conversion, from Deriv (never guessed). */
  async function rates(symbols: string[]): Promise<{ rates: Rates; missing: string[] }> {
    const out: Rates = {};
    const missing: string[] = [];
    for (const s of symbols) {
      const r = await load(apiSymbolFromForex(s), "1M", 3);
      const last = r.ok ? r.data.candles.at(-1)?.close : undefined;
      if (r.ok && r.data.provenance !== "stale" && last) out[s] = last;
      else missing.push(s);
    }
    return { rates: out, missing };
  }

  async function trades(actor: string): Promise<StoredTrade[]> {
    return store.listTrades(actor, nowS() - 10 * 86400);
  }

  const toRecord = (t: StoredTrade): TradeRecord => ({ id: t.id, symbol: t.symbol, market: t.market, direction: t.direction, openedAt: t.openedAt, closedAt: t.closedAt, riskAmount: t.riskAmount, pnl: t.pnl });

  /** Sizes a Forex trade and runs every protection. */
  async function sizeAndCheck(actor: string, req: { apiSymbol: string; entry: number; stop: number; target?: number | null; riskPct?: number }): Promise<{ size: SizeResult; evaluation: RiskEvaluation; profile: RiskProfile; ratesUsed: Rates }> {
    const symbol = forexSymbolFromApi(req.apiSymbol);
    if (!symbol || !FOREX_INSTRUMENTS.some((i) => i.symbol === symbol)) throw new SizingError("Position sizing for synthetic indices needs verified contract specifications (Deriv Stage F).", "unknown_instrument");
    const profile = await getProfile(actor);
    const need = ratesNeeded(symbol, profile.accountCurrency);
    const r = await rates(need);
    if (r.missing.length) throw new SizingError(`Live conversion rate unavailable for ${r.missing.join(", ")}; position size not calculated.`, "missing_rate");
    const riskPct = Math.min(req.riskPct ?? profile.riskPct, profile.maxRiskPct);
    const size = positionSize({ symbol, accountCurrency: profile.accountCurrency, balance: profile.balance, riskPct, entry: req.entry, stop: req.stop, target: req.target ?? null, rates: r.rates });
    const evaluation = evaluate(profile, (await trades(actor)).map(toRecord), { symbol, market: "forex", direction: req.entry > req.stop ? "long" : "short", riskAmount: size.actualRisk, rr: size.rr }, nowS(), await news(actor));
    if (!size.canTrade) evaluation.checks.unshift({ id: "lot", label: "Minimum lot size", result: "fail", detail: size.notes[0] ?? "Below the minimum lot." }), (evaluation.allowed = false);
    return { size, evaluation, profile, ratesUsed: r.rates };
  }

  /**
   * Risk gate for model results: a confirmed setup that breaks a risk rule
   * becomes NO TRADE with a failed "Risk rules" condition. Allowed setups
   * get their position size attached.
   */
  async function gate<T extends ModelResult>(actor: string, results: T[], market: "forex" | "deriv", apiSymbol: string): Promise<Array<T & { risk?: unknown }>> {
    const out: Array<T & { risk?: unknown }> = [];
    for (const r of results) {
      const live = r.status === "Confirmed setup" || r.status === "Active trade";
      if (!live || !r.plan) {
        out.push(r);
        continue;
      }
      if (market === "deriv") {
        out.push({ ...r, risk: { sizing: "unavailable", note: "Contract-based sizing for synthetic indices arrives in Deriv Stage F." } });
        continue;
      }
      try {
        const res = await sizeAndCheck(actor, { apiSymbol, entry: r.plan.entry.refined, stop: r.plan.stop, target: r.plan.targets[0]?.price ?? null });
        if (res.evaluation.allowed) out.push({ ...r, risk: { lots: res.size.lots, riskAmount: res.size.actualRisk, riskPct: res.size.actualRiskPct, checks: res.evaluation.checks } });
        else {
          const failed = res.evaluation.checks.filter((c) => c.result === "fail");
          out.push({
            ...r,
            status: "No trade",
            plan: null,
            direction: null,
            conditions: [...r.conditions, { id: "risk", label: "Your risk rules", role: "risk", required: true, result: "fail", detail: `Model conditions met, but blocked: ${failed.map((c) => `${c.label} — ${c.detail}`).join(" ")}`, evidence: [] }],
            risk: { blocked: true, checks: res.evaluation.checks },
          });
        }
      } catch (e) {
        out.push({
          ...r,
          status: "No trade",
          plan: null,
          direction: null,
          conditions: [...r.conditions, { id: "risk", label: "Your risk rules", role: "risk", required: true, result: "fail", detail: `Could not size the position safely: ${e instanceof Error ? e.message : String(e)}`, evidence: [] }],
        });
      }
    }
    return out;
  }

  async function status(actor: string) {
    const profile = await getProfile(actor);
    const list = await trades(actor);
    return { profile, summary: summarise(profile, list.map(toRecord), nowS()), open: list.filter((t) => t.closedAt === null), recent: list.filter((t) => t.closedAt !== null).slice(0, 20) };
  }

  async function logTrade(actor: string, t: { apiSymbol: string; direction: "long" | "short"; lots: number; entry: number; stop: number; target?: number | null; modelId?: string | null; notes?: string; openedAt?: number }) {
    const symbol = forexSymbolFromApi(t.apiSymbol);
    if (!symbol) throw new SizingError("Logging synthetic-index trades needs contract specifications (Deriv Stage F).", "unknown_instrument");
    const profile = await getProfile(actor);
    const r = await rates(ratesNeeded(symbol, profile.accountCurrency));
    if (r.missing.length) throw new SizingError(`Live conversion rate unavailable for ${r.missing.join(", ")}.`, "missing_rate");
    const riskAmount = Math.abs(tradePnl({ symbol, direction: t.direction, lots: t.lots, entry: t.entry, exit: t.stop, accountCurrency: profile.accountCurrency, rates: r.rates }));
    return store.addTrade({ actor, apiSymbol: t.apiSymbol, symbol, market: "forex", direction: t.direction, lots: t.lots, entry: t.entry, stop: t.stop, target: t.target ?? null, riskAmount, modelId: t.modelId ?? null, notes: t.notes ?? "", openedAt: t.openedAt ?? nowS() });
  }

  async function closeTrade(actor: string, id: string, exit: number) {
    const open = (await trades(actor)).find((t) => t.id === id && t.closedAt === null);
    if (!open) return null;
    const profile = await getProfile(actor);
    const r = await rates(ratesNeeded(open.symbol, profile.accountCurrency));
    if (r.missing.length) throw new SizingError(`Live conversion rate unavailable for ${r.missing.join(", ")}.`, "missing_rate");
    const pnl = tradePnl({ symbol: open.symbol, direction: open.direction, lots: open.lots, entry: open.entry, exit, accountCurrency: profile.accountCurrency, rates: r.rates });
    return store.closeTrade(actor, id, exit, pnl, nowS());
  }

  return { getProfile, rates, sizeAndCheck, gate, status, logTrade, closeTrade };
}
