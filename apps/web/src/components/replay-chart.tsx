"use client";

import { useEffect, useRef } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { DrawingsPrimitive } from "./drawings-primitive";
import type { Drawing, OhlcBar } from "@/lib/drawings";

export interface ReplayMarker {
  time: number;
  position: "aboveBar" | "belowBar" | "inBar";
  shape: "arrowUp" | "arrowDown" | "circle" | "square";
  color: string;
  text: string;
}

export interface ReplayLine {
  key: string;
  price: number;
  color: string;
  title: string;
  dotted?: boolean;
}

/**
 * Chart for bar-by-bar replay: appends bars incrementally (cheap at high
 * speed), shows trade markers and lines, and reports clicks as time + price
 * for the drawing tools.
 */
export function ReplayChart({
  bars,
  tfSeconds,
  decimals,
  markers,
  lines,
  drawings,
  preview,
  follow,
  height = 460,
  drawingMode,
  onPick,
  onHover,
}: {
  bars: OhlcBar[];
  tfSeconds: number;
  decimals: number;
  markers: ReplayMarker[];
  lines: ReplayLine[];
  drawings: Drawing[];
  preview: Drawing | null;
  follow: boolean;
  height?: number;
  /** When true, clicks are drawing input rather than chart navigation hints. */
  drawingMode: boolean;
  onPick: (time: number, price: number) => void;
  onHover: (time: number, price: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const markersApi = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const prim = useRef<DrawingsPrimitive | null>(null);
  const priceLines = useRef<{ key: string; lines: IPriceLine[] }>({ key: "", lines: [] });
  const rendered = useRef<{ first: number | null; len: number; tf: number }>({ first: null, len: 0, tf: 0 });
  const latest = useRef({ bars, tfSeconds, onPick, onHover, drawingMode });
  latest.current = { bars, tfSeconds, onPick, onHover, drawingMode };

  /** Logical index ↔ time, extrapolating beyond the bars on screen. */
  const logicalToTime = (logical: number) => {
    const { bars: b, tfSeconds: tf } = latest.current;
    if (!b.length) return 0;
    const i = Math.round(logical);
    if (i < 0) return b[0]!.time + i * tf;
    if (i >= b.length) return b[b.length - 1]!.time + (i - (b.length - 1)) * tf;
    return b[i]!.time;
  };
  const timeToX = (t: number): number | null => {
    const c = chart.current;
    const { bars: b, tfSeconds: tf } = latest.current;
    if (!c || !b.length) return null;
    let logical: number;
    if (t <= b[0]!.time) logical = (t - b[0]!.time) / tf;
    else if (t >= b[b.length - 1]!.time) logical = b.length - 1 + (t - b[b.length - 1]!.time) / tf;
    else {
      let lo = 0;
      let hi = b.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (b[mid]!.time <= t) lo = mid;
        else hi = mid;
      }
      logical = lo + (t - b[lo]!.time) / (b[hi]!.time - b[lo]!.time);
    }
    // logicalToCoordinate is only reliable for whole bar positions: interpolate between them.
    const ts = c.timeScale();
    const i = Math.floor(logical);
    const x0 = ts.logicalToCoordinate(i as never);
    if (x0 === null) return null;
    const frac = logical - i;
    if (frac === 0) return x0;
    const x1 = ts.logicalToCoordinate((i + 1) as never);
    return x1 === null ? x0 : x0 + (x1 - x0) * frac;
  };

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const c = createChart(node, {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#94a0b8", fontSize: 11 },
      grid: { vertLines: { color: "#18233b" }, horzLines: { color: "#18233b" } },
      rightPriceScale: { borderColor: "#222c42" },
      timeScale: { borderColor: "#222c42", timeVisible: true, rightOffset: 12 },
      crosshair: { mode: CrosshairMode.Normal },
      autoSize: true,
    });
    const s = c.addSeries(CandlestickSeries, {
      upColor: "#34b67a",
      downColor: "#e2555a",
      borderVisible: false,
      wickUpColor: "#34b67a",
      wickDownColor: "#e2555a",
      priceFormat: { type: "price", precision: decimals, minMove: 10 ** -decimals },
    });
    const p = new DrawingsPrimitive();
    s.attachPrimitive(p);
    markersApi.current = createSeriesMarkers(s, []);
    chart.current = c;
    series.current = s;
    prim.current = p;
    rendered.current = { first: null, len: 0, tf: 0 };

    const point = (param: MouseEventParams<Time>) => {
      if (!param.point) return null;
      const price = s.coordinateToPrice(param.point.y);
      const logical = param.logical ?? c.timeScale().coordinateToLogical(param.point.x);
      if (price === null || logical === null) return null;
      return { time: logicalToTime(logical), price };
    };
    const move = (param: MouseEventParams<Time>) => {
      if (!latest.current.drawingMode) return;
      const pt = point(param);
      if (pt) latest.current.onHover(pt.time, pt.price);
    };
    // Clicks are read from pointer events: reliable for quick successive clicks and touch.
    // A press that moves more than a few pixels is a pan, not a click.
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      const start = down;
      down = null;
      if (!latest.current.drawingMode || !start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5) return;
      const rect = node.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x > c.timeScale().width() || y > rect.height - c.timeScale().height()) return; // on an axis
      const price = s.coordinateToPrice(y);
      const logical = c.timeScale().coordinateToLogical(x);
      if (price === null || logical === null) return;
      latest.current.onPick(logicalToTime(logical), price);
    };
    node.addEventListener("pointerdown", onDown);
    node.addEventListener("pointerup", onUp);
    c.subscribeCrosshairMove(move);
    return () => {
      node.removeEventListener("pointerdown", onDown);
      node.removeEventListener("pointerup", onUp);
      c.unsubscribeCrosshairMove(move);
      c.remove();
      chart.current = null;
      series.current = null;
    };
    // The chart is rebuilt only when the price precision changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decimals]);

  // Bars: append/update the last bar when stepping forward; full reset otherwise.
  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const r = rendered.current;
    const toPoint = (b: OhlcBar) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close });
    const sameStart = bars.length > 0 && r.first === bars[0]!.time && r.tf === tfSeconds;
    if (sameStart && bars.length >= r.len && bars.length - r.len <= 3 && r.len > 0) {
      for (let i = Math.max(0, r.len - 1); i < bars.length; i++) s.update(toPoint(bars[i]!));
    } else {
      s.setData(bars.map(toPoint));
    }
    rendered.current = { first: bars[0]?.time ?? null, len: bars.length, tf: tfSeconds };
    if (follow && bars.length) chart.current?.timeScale().scrollToPosition(12, false);
  }, [bars, tfSeconds, follow]);

  useEffect(() => {
    markersApi.current?.setMarkers(
      [...markers].sort((a, b) => a.time - b.time).map((m) => ({ ...m, time: m.time as UTCTimestamp })) as SeriesMarker<Time>[],
    );
  }, [markers]);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const key = lines.map((l) => `${l.key}:${l.price}`).join("|");
    if (key === priceLines.current.key) return;
    for (const l of priceLines.current.lines) s.removePriceLine(l);
    priceLines.current = {
      key,
      lines: lines.map((l) => s.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.dotted ? LineStyle.Dotted : LineStyle.Dashed, axisLabelVisible: true, title: l.title })),
    };
  }, [lines]);

  useEffect(() => {
    prim.current?.set(drawings, preview, timeToX, decimals);
    // timeToX reads refs; re-run when the data it reads changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings, preview, decimals, bars, tfSeconds]);

  return <div ref={el} className={drawingMode ? "cursor-crosshair" : ""} style={{ height }} />;
}
