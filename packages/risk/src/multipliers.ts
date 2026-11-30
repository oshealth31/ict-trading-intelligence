import Decimal from "decimal.js";

/**
 * Contract-based risk for Deriv multipliers (Deriv Stage F). Analysis only:
 * this sizes a contract you would place yourself; nothing here trades.
 *
 * Deriv's rules, verified on 30 Nov 2026 against the public proposal call:
 *  - profit/loss = stake × multiplier × price change (%) − commission;
 *  - the commission is charged on opening and differs by index;
 *  - a stop loss closes the contract once the loss reaches the set amount;
 *  - a stop out closes it when the loss reaches the stake (on Boom 1000
 *    Deriv quoted it at 90% of the stake), so the loss is capped at the
 *    stake, but a sudden move can carry it past the stop loss up to there.
 */

export type MultiplierType = "MULTUP" | "MULTDOWN";

/** From contracts_for (per index). */
export interface MultiplierSpec {
  multipliers: number[];
  minStake: number;
  maxStake: number;
}

/** From a proposal (per index): commission as a share of stake × multiplier, and where the stop out sits. */
export interface MultiplierCosts {
  /** commission ÷ (stake × multiplier). */
  commissionRate: number;
  /** Stop-out loss ÷ stake (1 = the full stake). */
  stopOutFraction: number;
}

export interface MultiplierOption {
  multiplier: number;
  stake: number;
  commission: number;
  /** Loss if the stop is hit cleanly (your planned risk). */
  stopLossAmount: number;
  /** Profit at the first target, after commission (null without a target). */
  takeProfitAmount: number | null;
  /** The most you can lose: the stake (reached if a sudden move jumps the stop). */
  worstCase: number;
  /** stopLossAmount ÷ stake: how far towards the stop out the stop sits. */
  stopFraction: number;
  ok: boolean;
  reason: string;
}

export interface MultiplierSizeInput {
  direction: "long" | "short";
  entry: number;
  stop: number;
  target: number | null;
  /** Planned loss at the stop, in account currency. */
  riskAmount: number;
  /** Largest acceptable worst case (full stake), in account currency. */
  maxWorstCase: number;
  spec: MultiplierSpec;
  costs: MultiplierCosts;
  /** Most of the way to the stop out the stop may sit (sudden-move buffer). */
  maxStopFraction: number;
}

export interface MultiplierSizeResult {
  contractType: MultiplierType;
  options: MultiplierOption[];
  chosen: MultiplierOption | null;
  notes: string[];
}

const money = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();

/** Profit (positive) or loss (negative) at `price`, after commission; a loss never exceeds the stake. */
export function multiplierPnl(p: { direction: "long" | "short"; stake: number; multiplier: number; entry: number; price: number; commission: number }): number {
  const move = new Decimal(p.price).minus(p.entry).div(p.entry).times(p.direction === "long" ? 1 : -1);
  const gross = new Decimal(p.stake).times(p.multiplier).times(move);
  const net = gross.minus(p.commission);
  return money(Decimal.max(net, new Decimal(p.stake).negated()));
}

/**
 * Sudden-move buffer per family: how far towards the stop out the stop may
 * sit. Spike and jump indices keep the stop at most halfway, so a normal
 * adverse tick does not close the contract by stop out first.
 */
export function maxStopFraction(family: string | null): number {
  return family === "boom-crash" || family === "jump" ? 0.5 : 0.8;
}

/**
 * Sizes a multiplier contract so the loss at the stop equals the planned
 * risk, for every multiplier Deriv offers, and picks the highest multiplier
 * that passes every check (smallest stake, so the smallest worst case).
 */
export function sizeMultiplier(i: MultiplierSizeInput): MultiplierSizeResult {
  const contractType: MultiplierType = i.direction === "long" ? "MULTUP" : "MULTDOWN";
  const notes: string[] = [];
  if ((i.direction === "long") !== i.entry > i.stop) throw new Error("The stop must be below the entry for a long and above it for a short.");
  const dist = new Decimal(i.entry).minus(i.stop).abs().div(i.entry);
  const options: MultiplierOption[] = [...i.spec.multipliers]
    .sort((a, b) => a - b)
    .map((m) => {
      // planned loss = stake × m × (distance% + commission rate)
      const perStake = dist.plus(i.costs.commissionRate).times(m);
      const stakeD = new Decimal(i.riskAmount).div(perStake);
      const stake = money(stakeD);
      const commission = money(new Decimal(stake).times(m).times(i.costs.commissionRate));
      const stopLossAmount = money(new Decimal(stake).times(m).times(dist).plus(commission));
      const takeProfitAmount = i.target === null ? null : money(new Decimal(stake).times(m).times(new Decimal(i.target).minus(i.entry).abs().div(i.entry)).minus(commission));
      const stopFraction = stake > 0 ? stopLossAmount / stake : Infinity;
      let ok = true;
      let reason = "Passes every check.";
      if (stake < i.spec.minStake) (ok = false), (reason = `Stake ${stake} is below Deriv's minimum of ${i.spec.minStake}.`);
      else if (stake > i.spec.maxStake) (ok = false), (reason = `Stake ${stake} is above Deriv's maximum of ${i.spec.maxStake}.`);
      else if (stopFraction >= i.costs.stopOutFraction * 0.95) (ok = false), (reason = "The stop is at or beyond the stop out: the contract would close before your stop.");
      else if (stopFraction > i.maxStopFraction) (ok = false), (reason = `The stop sits ${Math.round(stopFraction * 100)}% of the way to the stop out; the limit for this index is ${Math.round(i.maxStopFraction * 100)}% (sudden-move buffer).`);
      else if (stake > i.maxWorstCase) (ok = false), (reason = `Worst case (the full stake, ${stake}) is above your per-trade cap of ${money(new Decimal(i.maxWorstCase))}.`);
      else if (stopLossAmount <= commission) (ok = false), (reason = "The stop is so close that the commission alone reaches it.");
      return { multiplier: m, stake, commission, stopLossAmount, takeProfitAmount, worstCase: stake, stopFraction: Math.round(stopFraction * 1000) / 1000, ok, reason };
    });
  const passing = options.filter((o) => o.ok);
  const chosen = passing.at(-1) ?? null;
  if (!chosen) notes.push("No multiplier fits this stop, your risk and the sudden-move buffer together. Widen nothing to force it: treat this as no trade, or plan a different stop.");
  else if (chosen.worstCase > i.riskAmount * 1.01) notes.push(`If a sudden move jumps the stop, the loss can reach the full stake (${chosen.worstCase}), more than the planned ${money(new Decimal(i.riskAmount))}.`);
  return { contractType, options, chosen, notes };
}

/** Planned and worst-case risk for a profile on a synthetic index. */
export function syntheticRiskBudget(p: { balance: number; riskPct: number; maxRiskPct: number; family: string | null }): { riskAmount: number; maxWorstCase: number } {
  const maxWorstCase = money(new Decimal(p.balance).times(p.maxRiskPct).div(100));
  // Planned risk may not be so large that the worst case (stake ≥ risk ÷ max stop fraction) breaks the cap.
  const planned = Decimal.min(new Decimal(p.balance).times(p.riskPct).div(100), new Decimal(maxWorstCase).times(maxStopFraction(p.family)));
  return { riskAmount: money(planned), maxWorstCase };
}
