import type { Candle, Tick } from "./types";

/**
 * Tick handling for Deriv Stage B. Ticks are facts from the feed: nothing
 * here invents a price, fills a hole, or builds a bar where no tick arrived.
 */

export interface TickGap {
  /** Epoch of the last tick before the gap. */
  from: number;
  /** Epoch of the first tick after the gap. */
  to: number;
  seconds: number;
  /** "closed" when trading hours say the market was shut for the whole gap. */
  reason: "missing" | "closed";
}

export interface TickReport {
  received: number;
  kept: number;
  invalid: number;
  /** Same epoch and same price, sent twice. */
  duplicates: number;
  /** Same epoch with a different price: the first one is kept. */
  conflicts: number;
  outOfOrder: number;
  /** Median seconds between ticks; null with fewer than 2 ticks. */
  intervalSec: number | null;
  gaps: TickGap[];
}

export interface CleanTicksOptions {
  /** Trading hours check, so a closed market is not reported as missing data. */
  isOpen?: (epoch: number) => boolean;
  /** A gap is reported when spacing exceeds this many median intervals... */
  gapFactor?: number;
  /** ...and at least this many seconds. */
  minGapSec?: number;
}

export function medianInterval(epochs: number[]): number | null {
  if (epochs.length < 2) return null;
  const d: number[] = [];
  for (let i = 1; i < epochs.length; i++) d.push(epochs[i]! - epochs[i - 1]!);
  d.sort((a, b) => a - b);
  const m = d.length >> 1;
  return d.length % 2 ? d[m]! : (d[m - 1]! + d[m]!) / 2;
}

/** Was the market closed for the whole span (checked once a minute)? */
function closedThroughout(from: number, to: number, isOpen: (e: number) => boolean): boolean {
  for (let e = from + 1; e < to; e += 60) if (isOpen(e)) return false;
  return !isOpen(to - 1);
}

/** Sorts, drops invalid and repeated ticks, and reports gaps. */
export function cleanTicks(ticks: Tick[], opts: CleanTicksOptions = {}): { ticks: Tick[]; report: TickReport } {
  const report: TickReport = { received: ticks.length, kept: 0, invalid: 0, duplicates: 0, conflicts: 0, outOfOrder: 0, intervalSec: null, gaps: [] };
  for (let i = 1; i < ticks.length; i++) if (ticks[i]!.epoch < ticks[i - 1]!.epoch) report.outOfOrder++;
  const valid = ticks.filter((t) => {
    const ok = Number.isFinite(t.quote) && Number.isFinite(t.epoch) && t.epoch > 0;
    if (!ok) report.invalid++;
    return ok;
  });
  // Stable sort keeps the first-received tick first within an epoch.
  const sorted = valid.map((t, i) => ({ t, i })).sort((a, b) => a.t.epoch - b.t.epoch || a.i - b.i).map((x) => x.t);
  const out: Tick[] = [];
  for (const t of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.epoch === t.epoch) {
      if (prev.quote === t.quote) report.duplicates++;
      else report.conflicts++;
      continue;
    }
    out.push(t);
  }
  report.kept = out.length;
  const interval = medianInterval(out.map((t) => t.epoch));
  report.intervalSec = interval;
  if (interval !== null) {
    const limit = Math.max(opts.minGapSec ?? 10, interval * (opts.gapFactor ?? 5));
    for (let i = 1; i < out.length; i++) {
      const from = out[i - 1]!.epoch;
      const to = out[i]!.epoch;
      if (to - from > limit) {
        const reason = opts.isOpen && closedThroughout(from, to, opts.isOpen) ? "closed" : "missing";
        report.gaps.push({ from, to, seconds: to - from, reason });
      }
    }
  }
  return { ticks: out, report };
}

/**
 * Bars of N ticks each (tick charts). A bar's time is its first tick's
 * epoch. Only a bar holding all N ticks is complete; the last, partial bar
 * is marked incomplete so analysis never treats it as final.
 */
export function ticksToTickBars(ticks: Tick[], n: number): Candle[] {
  if (!Number.isInteger(n) || n < 1) throw new Error("Tick bar size must be a positive whole number");
  const out: Candle[] = [];
  for (let i = 0; i < ticks.length; i += n) {
    const chunk = ticks.slice(i, i + n);
    let high = -Infinity;
    let low = Infinity;
    for (const t of chunk) {
      if (t.quote > high) high = t.quote;
      if (t.quote < low) low = t.quote;
    }
    out.push({ time: chunk[0]!.epoch, open: chunk[0]!.quote, high, low, close: chunk[chunk.length - 1]!.quote, complete: chunk.length === n, ticks: chunk.length, end: chunk[chunk.length - 1]!.epoch });
  }
  return out;
}

export type TickTimeframe = { kind: "ticks"; n: number } | { kind: "seconds"; seconds: number };

/** Timeframes built from ticks: N-tick bars ("100T") and seconds bars ("15S"). */
export const TICK_TIMEFRAMES = ["10T", "25T", "50T", "100T", "250T", "500T", "1000T", "5S", "10S", "15S", "30S"] as const;

export function parseTickTimeframe(tf: string): TickTimeframe | null {
  if (!(TICK_TIMEFRAMES as readonly string[]).includes(tf)) return null;
  const n = Number(tf.slice(0, -1));
  return tf.endsWith("T") ? { kind: "ticks", n } : { kind: "seconds", seconds: n };
}

export function isTickTimeframe(tf: string): boolean {
  return parseTickTimeframe(tf) !== null;
}

/**
 * A bounded, ordered tick store for one symbol. Rejects ticks at or before
 * the newest one it holds, so a replayed or backfilled tick is never counted
 * twice.
 */
export class TickBuffer {
  private items: Tick[] = [];
  constructor(private readonly capacity = 10_000) {}

  add(t: Tick): boolean {
    const last = this.items[this.items.length - 1];
    if (!Number.isFinite(t.quote) || (last && t.epoch <= last.epoch)) return false;
    this.items.push(t);
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity);
    return true;
  }

  /** Merges older or overlapping history without duplicating epochs. */
  merge(history: Tick[]): number {
    const byEpoch = new Map(this.items.map((t) => [t.epoch, t]));
    let added = 0;
    for (const t of history) {
      if (!Number.isFinite(t.quote) || byEpoch.has(t.epoch)) continue;
      byEpoch.set(t.epoch, t);
      added++;
    }
    this.items = [...byEpoch.values()].sort((a, b) => a.epoch - b.epoch).slice(-this.capacity);
    return added;
  }

  get last(): Tick | undefined {
    return this.items[this.items.length - 1];
  }

  get size(): number {
    return this.items.length;
  }

  list(): Tick[] {
    return [...this.items];
  }

  since(epoch: number): Tick[] {
    return this.items.filter((t) => t.epoch > epoch);
  }
}

/** Longest block: tick bars restart their count at least every 6 hours (UTC). */
export const TICK_BAR_BLOCK_SEC = 6 * 3600;

/**
 * Block length for N-tick bars, sized so a block holds about 20 or more
 * bars on a one-tick-per-second index while staying readable within the
 * tick-history limit. Blocks always divide the UTC day evenly.
 */
export function tickBarBlockSec(n: number): number {
  if (n <= 100) return 3600;
  if (n <= 250) return 2 * 3600;
  if (n <= 500) return 3 * 3600;
  return TICK_BAR_BLOCK_SEC;
}

/**
 * Tick bars counted from fixed UTC block boundaries (see tickBarBlockSec), so the same ticks
 * always give the same bars however the window is fetched (no repainting
 * of closed bars). A block's last bar may hold fewer than N ticks; it is
 * complete once the block has ended.
 */
export function anchoredTickBars(ticks: Tick[], n: number, nowSec: number, blockSec = tickBarBlockSec(n)): Candle[] {
  const out: Candle[] = [];
  let i = 0;
  while (i < ticks.length) {
    const block = Math.floor(ticks[i]!.epoch / blockSec) * blockSec;
    let j = i;
    while (j < ticks.length && ticks[j]!.epoch < block + blockSec) j++;
    const bars = ticksToTickBars(ticks.slice(i, j), n);
    if (bars.length && block + blockSec <= nowSec) bars[bars.length - 1]!.complete = true;
    out.push(...bars);
    i = j;
  }
  return out;
}
