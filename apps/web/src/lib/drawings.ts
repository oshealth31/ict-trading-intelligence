export type DrawingType = "hline" | "trend" | "rect" | "note";

export interface Drawing {
  id: string;
  type: DrawingType;
  color: string;
  t1: number;
  p1: number;
  t2?: number;
  p2?: number;
  text?: string;
}

/** Same palette the API accepts. */
export const DRAWING_COLORS = ["#4d8dff", "#34b67a", "#e2555a", "#d6aa4b", "#c084fc", "#e5e9f2"] as const;

export const TOOL_LABEL: Record<DrawingType, string> = {
  hline: "Horizontal line",
  trend: "Trend line",
  rect: "Zone",
  note: "Note",
};

export function rgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export interface OhlcBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** Group bars into wider ones (UTC-aligned), e.g. 5M → 15M or 1H. */
export function aggregate(bars: OhlcBar[], seconds: number): OhlcBar[] {
  const out: OhlcBar[] = [];
  for (const b of bars) {
    const t = b.time - (b.time % seconds);
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else out.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  return out;
}

export function newId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
