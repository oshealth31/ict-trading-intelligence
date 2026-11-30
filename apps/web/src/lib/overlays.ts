import { stateAt, type Analysis, type Detection } from "@ict/ict-engine";

export type Layer = "fvg" | "ob" | "structure" | "liquidity" | "pd";

export const LAYER_LABEL: Record<Layer, string> = {
  fvg: "FVG",
  ob: "Order blocks",
  structure: "BOS / MSS",
  liquidity: "Liquidity",
  pd: "Premium / discount",
};

export interface OverlayBox {
  id: string;
  from: number;
  /** null = extends to the right edge (still active). */
  to: number | null;
  low: number;
  high: number;
  color: string;
  label: string;
}

export interface OverlayLine {
  id: string;
  price: number;
  color: string;
  label: string;
  dotted?: boolean;
}

export interface OverlayMarker {
  time: number;
  position: "aboveBar" | "belowBar";
  color: string;
  shape: "arrowUp" | "arrowDown" | "circle" | "square";
  text: string;
}

export interface Overlays {
  boxes: OverlayBox[];
  lines: OverlayLine[];
  markers: OverlayMarker[];
}

const BULL = "52,182,122";
const BEAR = "226,85,90";
const ENDED = new Set(["filled", "inverted", "invalidated"]);

function endTime(d: Detection, asOf: number): number | null {
  const end = d.states.find((s) => ENDED.has(s.state) && s.at <= asOf);
  return end ? end.at : null;
}

/**
 * Turns an analysis into chart overlays. Only what was known at `asOf`
 * is drawn; boxes stop at the bar that ended them.
 */
export function buildOverlays(a: Analysis, layers: Set<Layer>, maxPerKind = 4): Overlays {
  const asOf = a.asOf ?? 0;
  const boxes: OverlayBox[] = [];
  const lines: OverlayLine[] = [];
  const markers: OverlayMarker[] = [];
  const recent = (concept: string) => a.detections.filter((d) => d.concept === concept).slice(-40);

  if (layers.has("fvg")) {
    const live = recent("fvg").filter((d) => endTime(d, asOf) === null).slice(-maxPerKind);
    for (const d of live) {
      const rgb = d.direction === "bullish" ? BULL : BEAR;
      boxes.push({ id: d.id, from: d.formedAt, to: null, low: d.low, high: d.high, color: rgb, label: `${d.direction === "bullish" ? "+" : "−"}FVG${stateAt(d, asOf) === "open" ? "" : ` (${stateAt(d, asOf)})`}` });
    }
  }

  if (layers.has("ob")) {
    const obs = [...recent("order-block"), ...recent("breaker")].filter((d) => endTime(d, asOf) === null).slice(-maxPerKind);
    for (const d of obs) {
      const rgb = d.direction === "bullish" ? BULL : BEAR;
      boxes.push({ id: d.id, from: d.formedAt, to: null, low: d.low, high: d.high, color: rgb, label: d.concept === "breaker" ? "Breaker" : `${d.direction === "bullish" ? "+" : "−"}OB` });
    }
  }

  if (layers.has("structure")) {
    for (const d of [...recent("bos"), ...recent("mss")].sort((x, y) => x.confirmedAt - y.confirmedAt).slice(-8)) {
      const up = d.direction === "bullish";
      markers.push({ time: d.confirmedAt, position: up ? "belowBar" : "aboveBar", color: up ? "#34b67a" : "#e2555a", shape: up ? "arrowUp" : "arrowDown", text: d.concept.toUpperCase() });
    }
  }

  if (layers.has("liquidity")) {
    for (const d of recent("liquidity-sweep").slice(-4)) {
      markers.push({ time: d.confirmedAt, position: d.tags.side === "buy-side" ? "aboveBar" : "belowBar", color: "#d6aa4b", shape: "circle", text: "Sweep" });
    }
    const { above, below } = a.liquidityTargets;
    if (above) lines.push({ id: above.id, price: above.high, color: "#34b67a", label: `BSL ${short(above)}` });
    if (below) lines.push({ id: below.id, price: below.low, color: "#e2555a", label: `SSL ${short(below)}` });
    for (const c of ["pdh", "pdl", "pwh", "pwl"]) {
      const d = a.detections.filter((x) => x.concept === c).at(-1);
      if (d && stateAt(d, asOf) === "untouched" && d.id !== above?.id && d.id !== below?.id) {
        lines.push({ id: d.id, price: d.low, color: c.endsWith("h") ? "rgba(52,182,122,0.7)" : "rgba(226,85,90,0.7)", label: c.toUpperCase() });
      }
    }
  }

  if (layers.has("pd") && a.dealingRange) {
    const r = a.dealingRange;
    const from = Math.min(r.highTime, r.lowTime);
    boxes.push({ id: "premium", from, to: null, low: r.equilibrium, high: r.high, color: BEAR, label: "Premium" });
    boxes.push({ id: "discount", from, to: null, low: r.low, high: r.equilibrium, color: BULL, label: "Discount" });
    lines.push({ id: "eq", price: r.equilibrium, color: "#94a0b8", label: "EQ 50%", dotted: true });
  }

  markers.sort((x, y) => x.time - y.time);
  return { boxes, lines, markers };
}

function short(d: Detection): string {
  const names: Record<string, string> = { "swing-high": "swing", "swing-low": "swing", "equal-highs": "EQH", "equal-lows": "EQL", pdh: "PDH", pdl: "PDL", pwh: "PWH", pwl: "PWL", "asia-high": "Asia H", "asia-low": "Asia L" };
  return names[d.concept] ?? d.concept;
}
