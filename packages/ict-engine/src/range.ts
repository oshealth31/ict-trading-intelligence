import type { Swing } from "./swings";
import type { Bar, Direction, EngineParams } from "./types";

export interface DealingRange {
  high: number;
  low: number;
  highTime: number;
  lowTime: number;
  equilibrium: number;
  /** Where the last close sits. */
  zone: "premium" | "discount" | "equilibrium";
  /** 0 = range low, 1 = range high (can be outside 0–1 after a break). */
  position: number;
  /** Set when the last close is beyond the range: the range is being broken. */
  outside: "above" | "below" | null;
  /** Direction of the most recent leg (low→high is bullish). */
  legDirection: Direction;
  /** Optimal trade entry: 62–79% retracement of the latest leg. */
  ote: { low: number; high: number; sweet: number; for: "long" | "short" };
  explanation: string;
}

/**
 * Dealing range as of the last bar: between the most recent confirmed
 * swing high and swing low (only swings confirmed by then). Equilibrium is
 * the 50% level; within ±equilibriumBand of it price is "equilibrium".
 */
export function dealingRange(bars: Bar[], swings: Swing[], p: EngineParams): DealingRange | null {
  const lastIndex = bars.length - 1;
  if (lastIndex < 0) return null;
  const known = swings.filter((s) => s.confirmIndex <= lastIndex);
  const hi = [...known].reverse().find((s) => s.kind === "high");
  const lo = [...known].reverse().find((s) => s.kind === "low");
  if (!hi || !lo || hi.price <= lo.price) return null;

  const close = bars[lastIndex]!.close;
  const size = hi.price - lo.price;
  const eq = lo.price + size / 2;
  const position = (close - lo.price) / size;
  const zone = Math.abs(position - 0.5) <= p.equilibriumBand ? "equilibrium" : position > 0.5 ? "premium" : "discount";
  const outside = position > 1 ? "above" : position < 0 ? "below" : null;
  const legDirection: Direction = hi.index > lo.index ? "bullish" : "bearish";
  const ote =
    legDirection === "bullish"
      ? { low: hi.price - 0.79 * size, high: hi.price - 0.62 * size, sweet: hi.price - 0.705 * size, for: "long" as const }
      : { low: lo.price + 0.62 * size, high: lo.price + 0.79 * size, sweet: lo.price + 0.705 * size, for: "short" as const };

  return {
    high: hi.price,
    low: lo.price,
    highTime: hi.time,
    lowTime: lo.time,
    equilibrium: eq,
    zone,
    position,
    outside,
    legDirection,
    ote,
    explanation: `Dealing range ${lo.price}–${hi.price}; equilibrium ${eq}. Last close ${close} is ${outside ? `${outside} the range: a new range forms once the next swing confirms` : `in ${zone} (${Math.round(position * 100)}% of the range)`}. Latest leg is ${legDirection}, so OTE is for ${ote.for}s at ${ote.low.toFixed(6)}–${ote.high.toFixed(6)}.`,
  };
}
