import { FOREX_INSTRUMENTS } from "@ict/core";
import { apiSymbolFromForex, forexSymbolFromApi } from "@ict/market-data";
import {
  DEFAULT_PROFILE,
  evaluate,
  maxStopFraction,
  multiplierPnl,
  positionSize,
  ratesNeeded,
  sizeMultiplier,
  summarise,
  syntheticRiskBudget,
  tradePnl,
  SizingError,
  type MultiplierSizeResult,
  type Rates,
  type RiskEvaluation,
  type NewsContext,
  type RiskProfile,
  type SizeResult,
  type TradeRecord,
} from "@ict/risk";
import type { MarketDataProvider, MultiplierContractSpec } from "@ict/market-data";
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

/** Currencies Deriv accounts are held in (fiat). */
const DERIV_CURRENCIES = ["USD", "EUR", "GBP", "AUD"];
const SPIKE_FAMILIES = new Set(["boom-crash", "jump"]);

export interface SyntheticTerms {
  /** Stake limits filled in from Deriv's quote when contracts_for omits them. */
  spec: MultiplierContractSpec & { minStake: number; maxStake: number };
  commissionRate: number;
  stopOutFraction: number;
  checkedAt: number;
}

export interface DerivQuote {
  at: number;
  spot: number;
  commission: number;
  stopLossPrice: number | null;
  takeProfitPrice: number | null;
  stopOutPrice: number | null;
  /** Stop distance as Deriv priced it (fraction of the price) vs the plan's. */
  stopDistance: { deriv: number | null; plan: number };
}

export interface SyntheticSizing {
  family: string | null;
  currency: string;
  riskAmount: number;
  maxWorstCase: number;
  sizing: MultiplierSizeResult;
  terms: SyntheticTerms;
  quote: DerivQuote | null;
  evaluation: RiskEvaluation;
  notes: string[];
}

export interface RiskServiceOptions {
  provider?: Pick<MarketDataProvider, "getMultiplierSpec" | "previewContract">;
  familyOf?: (apiSymbol: string) => Promise<string | null>;
}

export function createRiskService(store: Store, load: Loader, now: () => number = () => Date.now(), news: (actor: string) => Promise<NewsContext> = async () => ({ connected: false, windows: [] }), opts: RiskServiceOptions = {}) {
  const nowS = () => Math.floor(now() / 1000);

  // ---------- synthetic indices (Deriv Stage F) ----------

  const termsCache = new Map<string, SyntheticTerms>();
  /**
   * Contract terms for an index and direction: multipliers and stake limits
   * from contracts_for, commission rate and stop-out level from a read-only
   * proposal. Cached for 6 hours. Never guessed: no terms, no sizing.
   */
  async function syntheticTerms(apiSymbol: string, type: "MULTUP" | "MULTDOWN", currency: string): Promise<SyntheticTerms> {
    const key = `${apiSymbol}|${type}|${currency}`;
    const hit = termsCache.get(key);
    if (hit && nowS() - hit.checkedAt < 6 * 3600) return hit;
    if (!opts.provider?.getMultiplierSpec || !opts.provider.previewContract) throw new SizingError("Contract terms are unavailable (no Deriv feed).", "unknown_instrument");
    const spec = await opts.provider.getMultiplierSpec(apiSymbol);
    if (!spec || !spec.types.includes(type)) throw new SizingError(`Deriv offers no ${type === "MULTUP" ? "Up" : "Down"} multiplier contract on this index, so it cannot be sized.`, "unknown_instrument");
    // A 10-unit quote prices the commission precisely; fall back to Deriv's default stake if refused.
    const multiplier = spec.multipliers[Math.floor(spec.multipliers.length / 2)]!;
    type Quote = { proposal?: { commission?: number; limit_order?: { stop_out?: { order_amount?: number } }; contract_details?: { minimum_stake?: string; maximum_stake?: string }; validation_params?: { stake?: { min?: string; max?: string } } }; error?: { message?: string } };
    const ask = async (amount: number) => (await opts.provider!.previewContract!({ amount, basis: "stake", contract_type: type, currency, underlying_symbol: apiSymbol, multiplier })) as Quote;
    let stake = Math.min(Math.max(10, spec.minStake ?? 0), spec.maxStake ?? 10);
    let r = await ask(stake);
    if (!r.proposal && spec.defaultStake) r = await ask((stake = spec.defaultStake));
    const p = r.proposal;
    if (!p || typeof p.commission !== "number") throw new SizingError(`Deriv did not price this contract${r.error?.message ? `: ${r.error.message}` : ""}.`, "unknown_instrument");
    const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
    const minStake = spec.minStake ?? num(p.contract_details?.minimum_stake) ?? num(p.validation_params?.stake?.min);
    const maxStake = spec.maxStake ?? num(p.contract_details?.maximum_stake) ?? num(p.validation_params?.stake?.max);
    if (minStake === null || maxStake === null) throw new SizingError("Deriv did not state the stake limits for this contract, so it cannot be sized.", "unknown_instrument");
    const stopOut = Math.abs(Number(p.limit_order?.stop_out?.order_amount ?? stake));
    const terms = { spec: { ...spec, minStake, maxStake }, commissionRate: p.commission / (stake * multiplier), stopOutFraction: Math.min(1, stopOut / stake), checkedAt: nowS() };
    termsCache.set(key, terms);
    return terms;
  }

  /** Prices the chosen contract with Deriv (read-only) so its stop and commission can be checked. */
  async function derivQuote(apiSymbol: string, currency: string, sz: MultiplierSizeResult, entry: number, stop: number): Promise<DerivQuote | null> {
    const c = sz.chosen;
    if (!c || !opts.provider?.previewContract) return null;
    try {
      const limit: Record<string, number> = { stop_loss: c.stopLossAmount };
      if (c.takeProfitAmount !== null && c.takeProfitAmount > 0) limit.take_profit = c.takeProfitAmount;
      const r = (await opts.provider.previewContract({ amount: c.stake, basis: "stake", contract_type: sz.contractType, currency, underlying_symbol: apiSymbol, multiplier: c.multiplier, limit_order: limit })) as {
        proposal?: { spot?: number; commission?: number; limit_order?: Record<string, { value?: string } | undefined> };
      };
      const p = r.proposal;
      if (!p || typeof p.spot !== "number") return null;
      const price = (k: string) => (p.limit_order?.[k]?.value !== undefined ? Number(p.limit_order[k]!.value) : null);
      const sl = price("stop_loss");
      return {
        at: nowS(),
        spot: p.spot,
        commission: Number(p.commission ?? 0),
        stopLossPrice: sl,
        takeProfitPrice: price("take_profit"),
        stopOutPrice: price("stop_out"),
        stopDistance: { deriv: sl === null ? null : Math.abs(p.spot - sl) / p.spot, plan: Math.abs(entry - stop) / entry },
      };
    } catch {
      return null;
    }
  }

  /** The same setup is re-evaluated every minute; its sizing (and Deriv quote) is reused for 60 s. */
  const sizingCache = new Map<string, { at: number; value: SyntheticSizing }>();
  async function sizeSyntheticCached(actor: string, req: { apiSymbol: string; entry: number; stop: number; target?: number | null }): Promise<SyntheticSizing> {
    const key = `${actor}|${req.apiSymbol}|${req.entry}|${req.stop}|${req.target ?? ""}`;
    const hit = sizingCache.get(key);
    if (hit && nowS() - hit.at < 60) return hit.value;
    const value = await sizeSynthetic(actor, req);
    sizingCache.set(key, { at: nowS(), value });
    if (sizingCache.size > 500) sizingCache.delete(sizingCache.keys().next().value!);
    return value;
  }

  /** Sizes a multiplier contract for a synthetic index and runs every protection. */
  async function sizeSynthetic(actor: string, req: { apiSymbol: string; entry: number; stop: number; target?: number | null; riskPct?: number }): Promise<SyntheticSizing> {
    const profile = await getProfile(actor);
    if (!DERIV_CURRENCIES.includes(profile.accountCurrency)) throw new SizingError(`Deriv accounts are held in ${DERIV_CURRENCIES.join(", ")}; set your account currency to one of these to size synthetic contracts.`, "missing_rate");
    const family = (await opts.familyOf?.(req.apiSymbol)) ?? null;
    const direction = req.entry > req.stop ? "long" : "short";
    const type = direction === "long" ? "MULTUP" : "MULTDOWN";
    const terms = await syntheticTerms(req.apiSymbol, type, profile.accountCurrency);
    const budget = syntheticRiskBudget({ balance: profile.balance, riskPct: Math.min(req.riskPct ?? profile.riskPct, profile.maxRiskPct), maxRiskPct: profile.maxRiskPct, family });
    const sizing = sizeMultiplier({ direction, entry: req.entry, stop: req.stop, target: req.target ?? null, riskAmount: budget.riskAmount, maxWorstCase: budget.maxWorstCase, spec: terms.spec, costs: { commissionRate: terms.commissionRate, stopOutFraction: terms.stopOutFraction }, maxStopFraction: maxStopFraction(family) });
    const quote = await derivQuote(req.apiSymbol, profile.accountCurrency, sizing, req.entry, req.stop);
    const c = sizing.chosen;
    // Spike and jump indices count the worst case (the full stake) against your limits: a spike can jump the stop.
    const counted = c ? (SPIKE_FAMILIES.has(family ?? "") ? c.worstCase : c.stopLossAmount) : budget.riskAmount;
    const rr = c && c.takeProfitAmount !== null && c.stopLossAmount > 0 ? Math.round((c.takeProfitAmount / c.stopLossAmount) * 100) / 100 : null;
    const evaluation = evaluate(profile, (await trades(actor)).map(toRecord), { symbol: req.apiSymbol, market: "deriv", direction, riskAmount: counted, rr }, nowS(), await news(actor));
    if (!c) evaluation.checks.unshift({ id: "contract", label: "Contract fits", result: "fail", detail: sizing.notes[0] ?? "No multiplier fits." }), (evaluation.allowed = false);
    const notes = [
      "Multipliers open at the current price (there is no limit order): open only when price is at the entry zone, so the stop-loss amount lands at the planned stop.",
      ...sizing.notes,
      SPIKE_FAMILIES.has(family ?? "") ? "Your daily and weekly loss limits count the full stake for this index, because a spike or jump can pass the stop." : "",
      quote ? `Deriv priced this contract at ${new Date(quote.at * 1000).toISOString().slice(11, 19)} UTC: commission ${quote.commission}.` : "Deriv's own quote could not be fetched; the figures above are calculated from its published terms.",
    ].filter(Boolean);
    return { family, currency: profile.accountCurrency, riskAmount: budget.riskAmount, maxWorstCase: budget.maxWorstCase, sizing, terms, quote, evaluation, notes };
  }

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
        try {
          const s = await sizeSyntheticCached(actor, { apiSymbol, entry: r.plan.entry.refined, stop: r.plan.stop, target: r.plan.targets[0]?.price ?? null });
          if (s.evaluation.allowed && s.sizing.chosen) out.push({ ...r, risk: { contract: { type: s.sizing.contractType, ...s.sizing.chosen }, currency: s.currency, quote: s.quote, checks: s.evaluation.checks, notes: s.notes } });
          else {
            const failed = s.evaluation.checks.filter((c) => c.result === "fail");
            out.push({ ...r, status: "No trade", plan: null, direction: null, conditions: [...r.conditions, { id: "risk", label: "Your risk rules", role: "risk", required: true, result: "fail", detail: `Strategy conditions met, but blocked: ${failed.map((c) => `${c.label} — ${c.detail}`).join(" ")}`, evidence: [] }], risk: { blocked: true, checks: s.evaluation.checks } });
          }
        } catch (e) {
          out.push({ ...r, status: "No trade", plan: null, direction: null, conditions: [...r.conditions, { id: "risk", label: "Your risk rules", role: "risk", required: true, result: "fail", detail: `Could not size the contract safely: ${e instanceof Error ? e.message : String(e)}`, evidence: [] }] });
        }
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

  /**
   * Logs a synthetic trade you placed yourself: stake and multiplier as in
   * your Deriv contract. Planned risk = loss at the stop; worst case = stake.
   */
  async function logSyntheticTrade(actor: string, t: { apiSymbol: string; direction: "long" | "short"; stake: number; multiplier: number; entry: number; stop: number; target?: number | null; commission?: number | null; modelId?: string | null; notes?: string; openedAt?: number }) {
    const profile = await getProfile(actor);
    const type = t.direction === "long" ? "MULTUP" : "MULTDOWN";
    let commission = t.commission ?? null;
    if (commission === null) {
      const terms = await syntheticTerms(t.apiSymbol, type, DERIV_CURRENCIES.includes(profile.accountCurrency) ? profile.accountCurrency : "USD");
      if (!terms.spec.multipliers.includes(t.multiplier)) throw new SizingError(`Deriv offers multipliers ${terms.spec.multipliers.join(", ")} on this index.`, "unknown_instrument");
      commission = Math.round(t.stake * t.multiplier * terms.commissionRate * 100) / 100;
    }
    const riskAmount = Math.abs(multiplierPnl({ direction: t.direction, stake: t.stake, multiplier: t.multiplier, entry: t.entry, price: t.stop, commission }));
    return store.addTrade({
      actor,
      apiSymbol: t.apiSymbol,
      symbol: t.apiSymbol,
      market: "deriv",
      direction: t.direction,
      lots: t.stake,
      entry: t.entry,
      stop: t.stop,
      target: t.target ?? null,
      riskAmount,
      modelId: t.modelId ?? null,
      notes: t.notes ?? "",
      openedAt: t.openedAt ?? nowS(),
      contract: { type, multiplier: t.multiplier, stake: t.stake, commission, worstCase: t.stake },
    });
  }

  async function logTrade(actor: string, t: { apiSymbol: string; direction: "long" | "short"; lots: number; entry: number; stop: number; target?: number | null; modelId?: string | null; notes?: string; openedAt?: number }) {
    const symbol = forexSymbolFromApi(t.apiSymbol);
    if (!symbol) throw new SizingError("Synthetic trades are logged with a stake and multiplier.", "unknown_instrument");
    const profile = await getProfile(actor);
    const r = await rates(ratesNeeded(symbol, profile.accountCurrency));
    if (r.missing.length) throw new SizingError(`Live conversion rate unavailable for ${r.missing.join(", ")}.`, "missing_rate");
    const riskAmount = Math.abs(tradePnl({ symbol, direction: t.direction, lots: t.lots, entry: t.entry, exit: t.stop, accountCurrency: profile.accountCurrency, rates: r.rates }));
    return store.addTrade({ actor, apiSymbol: t.apiSymbol, symbol, market: "forex", direction: t.direction, lots: t.lots, entry: t.entry, stop: t.stop, target: t.target ?? null, riskAmount, modelId: t.modelId ?? null, notes: t.notes ?? "", openedAt: t.openedAt ?? nowS() });
  }

  /** Closes a trade at an exit price; synthetic trades may instead record the actual result from Deriv. */
  async function closeTrade(actor: string, id: string, exit: number, actualPnl?: number | null) {
    const open = (await trades(actor)).find((t) => t.id === id && t.closedAt === null);
    if (!open) return null;
    if (open.market === "deriv" && open.contract) {
      const c = open.contract;
      const pnl = actualPnl ?? multiplierPnl({ direction: open.direction, stake: c.stake, multiplier: c.multiplier, entry: open.entry, price: exit, commission: c.commission });
      return store.closeTrade(actor, id, exit, Math.max(pnl, -c.stake), nowS());
    }
    const profile = await getProfile(actor);
    const r = await rates(ratesNeeded(open.symbol, profile.accountCurrency));
    if (r.missing.length) throw new SizingError(`Live conversion rate unavailable for ${r.missing.join(", ")}.`, "missing_rate");
    const pnl = tradePnl({ symbol: open.symbol, direction: open.direction, lots: open.lots, entry: open.entry, exit, accountCurrency: profile.accountCurrency, rates: r.rates });
    return store.closeTrade(actor, id, exit, pnl, nowS());
  }

  return { getProfile, rates, sizeAndCheck, sizeSynthetic, syntheticTerms, gate, status, logTrade, logSyntheticTrade, closeTrade };
}
