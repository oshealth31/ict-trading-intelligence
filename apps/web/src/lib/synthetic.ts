import type { OverlayMarker } from "./overlays";

/**
 * Synthetic chart workspace helpers (Deriv Stage C). Nothing here predicts
 * anything: it labels what the closed bars already show.
 */

export const SYNTH_TIMEFRAME_GROUPS: Array<{ label: string; tfs: string[] }> = [
  { label: "Time", tfs: ["M", "W", "D", "4H", "1H", "30M", "15M", "5M", "1M"] },
  { label: "Seconds", tfs: ["30S", "15S", "10S", "5S"] },
  { label: "Ticks", tfs: ["1000T", "500T", "250T", "100T", "50T", "25T", "10T", "Ticks"] },
];

export interface SuddenMove {
  time: number;
  direction: "up" | "down";
  /** Bar range as a multiple of the median range of the bars before it. */
  multiple: number;
  range: number;
}

interface BarLike {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  complete?: boolean;
}

/**
 * Past bars whose range was far larger than usual (Boom/Crash spikes,
 * Jump index jumps). Each bar is judged only against the bars before it,
 * and only closed bars are considered. A record of what happened, not a
 * forecast: the timing of these moves is random.
 */
export function suddenMoves(bars: BarLike[], opts: { multiple?: number; lookback?: number; minHistory?: number } = {}): SuddenMove[] {
  const k = opts.multiple ?? 6;
  const lookback = opts.lookback ?? 100;
  const minHistory = opts.minHistory ?? 20;
  const closed = bars.filter((b) => b.complete !== false);
  const out: SuddenMove[] = [];
  for (let i = minHistory; i < closed.length; i++) {
    const window = closed.slice(Math.max(0, i - lookback), i).map((b) => b.high - b.low).sort((a, b) => a - b);
    const median = window[window.length >> 1]!;
    const b = closed[i]!;
    const range = b.high - b.low;
    if (median > 0 && range >= k * median) {
      out.push({ time: b.time, direction: b.close >= b.open ? "up" : "down", multiple: Math.round((range / median) * 10) / 10, range });
    }
  }
  return out;
}

export function suddenMoveMarkers(moves: SuddenMove[]): OverlayMarker[] {
  return moves.map((m) => ({
    time: m.time,
    position: m.direction === "up" ? "aboveBar" : "belowBar",
    color: "#a78bfa",
    shape: "square",
    // No label: on a phone the numbers crowd the chart; the banner explains the squares.
    text: "",
  }));
}

/** Families where sudden-move markers are switched on by default. */
export const SUDDEN_MOVE_FAMILIES = new Set(["boom-crash", "jump", "daily-trend"]);

/** Seconds per bar for live updates, or the tick count for tick bars. */
export function liveBarSpec(tf: string, native: Record<string, number>): { secondsPerBar?: number; ticksPerBar?: number } {
  if (native[tf]) return { secondsPerBar: native[tf] };
  const m = /^(\d+)([ST])$/.exec(tf);
  if (!m) return {};
  return m[2] === "S" ? { secondsPerBar: Number(m[1]) } : { ticksPerBar: Number(m[1]) };
}
