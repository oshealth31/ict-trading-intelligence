import Decimal from "decimal.js";
import { FOREX_INSTRUMENTS, type ForexInstrument } from "@ict/core";

/**
 * Forex position sizing with exact decimal arithmetic.
 *
 * pip value per standard lot (quote currency) = pip size × contract size
 * then converted to the account currency:
 *   quote = account        → as is            (EUR/USD, USD account: $10)
 *   base  = account        → ÷ pair price     (USD/JPY: ¥1000 ÷ price)
 *   otherwise              → × rate(quote→account) using a live pair
 *                            (EUR/GBP: £10 × GBP/USD; EUR/JPY: ¥1000 ÷ USD/JPY)
 * A missing rate is an error: the calculator never guesses a conversion.
 */

/** Latest prices by our symbol, e.g. { "USD/JPY": 151.42, "GBP/USD": 1.2675 }. */
export type Rates = Record<string, number>;

export class SizingError extends Error {
  constructor(
    message: string,
    readonly code: "unknown_instrument" | "missing_rate" | "bad_input",
  ) {
    super(message);
    this.name = "SizingError";
  }
}

export interface LotRules {
  minLot: number;
  maxLot: number;
  lotStep: number;
}

export const DEFAULT_LOT_RULES: LotRules = { minLot: 0.01, maxLot: 50, lotStep: 0.01 };

export function forexSpec(symbol: string): ForexInstrument {
  const s = FOREX_INSTRUMENTS.find((i) => i.symbol === symbol);
  if (!s) throw new SizingError(`No specification for ${symbol}`, "unknown_instrument");
  return s;
}

/** Conversion factor from `from` currency to `to` currency using available pairs. */
export function conversionRate(from: string, to: string, rates: Rates): Decimal {
  if (from === to) return new Decimal(1);
  const direct = rates[`${from}/${to}`];
  if (direct && direct > 0) return new Decimal(direct);
  const inverse = rates[`${to}/${from}`];
  if (inverse && inverse > 0) return new Decimal(1).div(inverse);
  throw new SizingError(`No live rate to convert ${from} to ${to} (need ${from}/${to} or ${to}/${from}).`, "missing_rate");
}

/** Value of one pip for one standard lot, in the account currency. */
export function pipValuePerLot(symbol: string, accountCurrency: string, rates: Rates): Decimal {
  const spec = forexSpec(symbol);
  const pip = new Decimal(10).pow(spec.pipLocation);
  const inQuote = pip.mul(spec.contractSize);
  return inQuote.mul(conversionRate(spec.quote, accountCurrency, rates));
}

export interface SizeInput {
  symbol: string;
  accountCurrency: string;
  balance: number;
  riskPct: number;
  entry: number;
  stop: number;
  target?: number | null;
  rates: Rates;
  lotRules?: Partial<LotRules>;
}

export interface SizeResult {
  symbol: string;
  riskBudget: number;
  stopPips: number;
  pipValuePerLot: number;
  rawLots: number;
  /** Rounded DOWN to the lot step, so actual risk never exceeds the budget. */
  lots: number;
  actualRisk: number;
  actualRiskPct: number;
  rr: number | null;
  rewardAmount: number | null;
  canTrade: boolean;
  notes: string[];
}

export function positionSize(input: SizeInput): SizeResult {
  const rules = { ...DEFAULT_LOT_RULES, ...input.lotRules };
  if (!(input.balance > 0)) throw new SizingError("Balance must be positive.", "bad_input");
  if (!(input.riskPct > 0) || input.riskPct > 100) throw new SizingError("Risk % must be between 0 and 100.", "bad_input");
  if (!(input.entry > 0) || !(input.stop > 0) || input.entry === input.stop) throw new SizingError("Entry and stop must be positive and different.", "bad_input");

  const spec = forexSpec(input.symbol);
  const pip = new Decimal(10).pow(spec.pipLocation);
  const stopPips = new Decimal(input.entry).minus(input.stop).abs().div(pip);
  const pv = pipValuePerLot(input.symbol, input.accountCurrency, input.rates);
  const budget = new Decimal(input.balance).mul(input.riskPct).div(100);
  const raw = budget.div(stopPips.mul(pv));
  // Round away binary-like noise (e.g. 0.49999999999999999999) before flooring to the lot step.
  const steps = raw.toDecimalPlaces(8, Decimal.ROUND_HALF_UP).div(rules.lotStep).floor();
  let lots = steps.mul(rules.lotStep);
  const notes: string[] = [];
  let canTrade = true;
  if (lots.lt(rules.minLot)) {
    canTrade = false;
    notes.push(`The stop is too wide for this risk: even ${rules.minLot} lots would risk more than ${input.riskPct}% of the balance.`);
    lots = new Decimal(0);
  }
  if (lots.gt(rules.maxLot)) {
    lots = new Decimal(rules.maxLot);
    notes.push(`Capped at the maximum of ${rules.maxLot} lots.`);
  }
  const actual = lots.mul(stopPips).mul(pv);

  let rr: number | null = null;
  let reward: number | null = null;
  if (input.target !== undefined && input.target !== null) {
    const isLong = input.entry > input.stop;
    const rewardDist = isLong ? input.target - input.entry : input.entry - input.target;
    if (rewardDist <= 0) notes.push("The target is on the wrong side of the entry.");
    else {
      rr = new Decimal(rewardDist).div(new Decimal(input.entry).minus(input.stop).abs()).toDecimalPlaces(2).toNumber();
      reward = lots.mul(new Decimal(rewardDist).div(pip)).mul(pv).toDecimalPlaces(2).toNumber();
    }
  }

  return {
    symbol: input.symbol,
    riskBudget: budget.toDecimalPlaces(2).toNumber(),
    stopPips: stopPips.toDecimalPlaces(1).toNumber(),
    pipValuePerLot: pv.toDecimalPlaces(4).toNumber(),
    rawLots: raw.toDecimalPlaces(4).toNumber(),
    lots: lots.toDecimalPlaces(2).toNumber(),
    actualRisk: actual.toDecimalPlaces(2).toNumber(),
    actualRiskPct: actual.div(input.balance).mul(100).toDecimalPlaces(3).toNumber(),
    rr,
    rewardAmount: reward,
    canTrade,
    notes,
  };
}

/** Profit or loss of a closed trade in the account currency (conversion at close). */
export function tradePnl(p: { symbol: string; direction: "long" | "short"; lots: number; entry: number; exit: number; accountCurrency: string; rates: Rates }): number {
  const spec = forexSpec(p.symbol);
  const pip = new Decimal(10).pow(spec.pipLocation);
  const pips = new Decimal(p.exit).minus(p.entry).div(pip).mul(p.direction === "long" ? 1 : -1);
  // For base = account, convert at the exit price (that is the price the quote amount is realised at).
  const rates = spec.base === p.accountCurrency ? { ...p.rates, [p.symbol]: p.exit } : p.rates;
  return pips.mul(p.lots).mul(pipValuePerLot(p.symbol, p.accountCurrency, rates)).toDecimalPlaces(2).toNumber();
}

/** Which live pairs are needed to size a symbol for an account currency. */
export function ratesNeeded(symbol: string, accountCurrency: string): string[] {
  const spec = forexSpec(symbol);
  if (spec.quote === accountCurrency) return [];
  if (spec.base === accountCurrency) return [symbol];
  const candidates = [`${spec.quote}/${accountCurrency}`, `${accountCurrency}/${spec.quote}`];
  return candidates.filter((c) => FOREX_INSTRUMENTS.some((i) => i.symbol === c)).slice(0, 1);
}
