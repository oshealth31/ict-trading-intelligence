import type { Bar, EngineParams } from "./types";

/**
 * Engine settings for Deriv synthetic indices (Deriv Stage D). Families are
 * the ones discovered from the feed; anything unknown keeps the defaults.
 */

/**
 * The index's price step: the greatest common divisor of all price
 * differences in the bars (in units of the last decimal). Works on any
 * timeframe, even when consecutive closes never differ by a single step.
 */
export function priceStep(bars: Bar[], decimals: number): number | null {
  const unit = 10 ** -decimals;
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  let g = 0;
  const add = (x: number, y: number) => {
    const d = Math.round(Math.abs(x - y) / unit);
    if (d > 0) g = gcd(g, d);
  };
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    add(b.high, b.low);
    add(b.open, b.close);
    if (i > 0) add(b.close, bars[i - 1]!.close);
    if (g === 1) break;
  }
  return g > 0 ? Number((g * unit).toFixed(decimals)) : null;
}

export interface SyntheticSettings {
  params: Partial<EngineParams>;
  /** Plain-language notes shown with the analysis. */
  notes: string[];
}

export function syntheticEngineParams(family: string | null | undefined, bars: Bar[], decimals: number): SyntheticSettings {
  switch (family) {
    case "boom-crash":
    case "jump":
      return {
        params: { atrMethod: "median", spikeMultiple: 6 },
        notes: [
          "Volatility is measured with the median range, so spikes do not inflate it.",
          "Patterns created by a spike or jump bar are marked spike-driven and ignored by the setup models.",
        ],
      };
    case "daily-trend":
      return { params: { spikeMultiple: 6 }, notes: ["Patterns created by unusually large bars are marked spike-driven."] };
    case "step": {
      const step = priceStep(bars, decimals);
      return step
        ? { params: { minZoneSize: 3 * step }, notes: [`Price moves in steps of ${step}; gaps smaller than 3 steps (${(3 * step).toFixed(decimals)}) are ignored.`] }
        : { params: {}, notes: [] };
    }
    default:
      return { params: {}, notes: [] };
  }
}
