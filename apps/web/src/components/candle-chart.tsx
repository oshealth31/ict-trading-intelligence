"use client";

import { useEffect, useRef } from "react";
import { BoxesPrimitive } from "./box-primitive";
import type { Overlays } from "@/lib/overlays";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  createTextWatermark,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";

export interface ChartLevel {
  price: number;
  label: string;
  kind: "bsl" | "ssl" | "fvg" | "ob" | "pd" | "entry" | "stop" | "tp";
}

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Tick bars: ticks already in the bar. */
  ticks?: number;
  /** Tick bars: epoch of the bar's last tick. */
  end?: number;
}

/** Tick bars restart their count at these UTC boundaries (matches the server). */
const TICK_BAR_BLOCK_SEC = 6 * 3600;

export interface LiveFeed {
  /** Subscribe to ticks; returns an unsubscribe function. */
  subscribe: (onTick: (t: { epoch: number; quote: number }) => void) => () => void;
}

const LEVEL_COLOR: Record<ChartLevel["kind"], string> = {
  bsl: "#34b67a",
  ssl: "#e2555a",
  fvg: "#4d8dff",
  ob: "#d6aa4b",
  pd: "#94a0b8",
  entry: "#4d8dff",
  stop: "#e2555a",
  tp: "#34b67a",
};

export function CandleChart({
  bars,
  points,
  levels = [],
  decimals,
  height = 420,
  demo = false,
  live,
  secondsPerBar,
  ticksPerBar,
  extraMarkers,
  overlays,
  focusTime,
}: {
  bars?: Bar[];
  /** Tick mode: a line through raw tick prices. */
  points?: Array<{ time: number; value: number }>;
  levels?: ChartLevel[];
  decimals: number;
  height?: number;
  demo?: boolean;
  live?: LiveFeed;
  secondsPerBar?: number;
  /** Tick bars: a new bar starts after this many ticks (or at a 6-hour UTC boundary). */
  ticksPerBar?: number;
  /** Markers shown alongside the ICT overlays (e.g. past sudden moves). */
  extraMarkers?: Overlays["markers"];
  overlays?: Overlays;
  /** Scrolls the chart to show this bar time. */
  focusTime?: number | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = createChart(el, {
      height,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#94a0b8", fontSize: 11 },
      grid: { vertLines: { color: "#18233b" }, horzLines: { color: "#18233b" } },
      rightPriceScale: { borderColor: "#222c42" },
      timeScale: { borderColor: "#222c42", timeVisible: true, secondsVisible: !!points },
      crosshair: { mode: CrosshairMode.Normal },
      autoSize: true,
    });
    const priceFormat = { type: "price" as const, precision: decimals, minMove: 10 ** -decimals };
    let candleSeries: ISeriesApi<"Candlestick"> | null = null;
    let lineSeries: ISeriesApi<"Line"> | null = null;

    if (points) {
      lineSeries = chart.addSeries(LineSeries, { color: "#4d8dff", lineWidth: 2, priceFormat });
      // Several ticks can share a second; keep the last one per second.
      const dedup = new Map<number, number>();
      for (const p of points) dedup.set(p.time, p.value);
      lineSeries.setData([...dedup].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time: time as UTCTimestamp, value })));
    } else {
      candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: "#34b67a",
        downColor: "#e2555a",
        borderVisible: false,
        wickUpColor: "#34b67a",
        wickDownColor: "#e2555a",
        priceFormat,
      });
      candleSeries.setData((bars ?? []).map((c) => ({ time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })));
      for (const l of levels) {
        candleSeries.createPriceLine({ price: l.price, color: LEVEL_COLOR[l.kind], lineWidth: 1, lineStyle: l.kind === "pd" ? LineStyle.Dotted : LineStyle.Dashed, axisLabelVisible: true, title: l.label });
      }
      if (overlays) {
        const boxes = new BoxesPrimitive();
        candleSeries.attachPrimitive(boxes);
        boxes.setBoxes(overlays.boxes);
        for (const l of overlays.lines) {
          candleSeries.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.dotted ? LineStyle.Dotted : LineStyle.Dashed, axisLabelVisible: true, title: l.label });
        }
      }
      const allMarkers = [...(overlays?.markers ?? []), ...(extraMarkers ?? [])].sort((a, b) => a.time - b.time);
      if (allMarkers.length) {
        createSeriesMarkers(
          candleSeries,
          allMarkers.map((m) => ({ ...m, time: m.time as UTCTimestamp })),
        );
      }
    }

    if (demo) {
      createTextWatermark(chart.panes()[0]!, {
        horzAlign: "center",
        vertAlign: "center",
        lines: [
          { text: "DEMO DATA", color: "rgba(214,170,75,0.18)", fontSize: 44, fontStyle: "bold" },
          { text: "not real prices", color: "rgba(214,170,75,0.18)", fontSize: 16 },
        ],
      });
    }
    chart.timeScale().fitContent();
    chartRef.current = chart;

    // Live updates: fold each tick into the current bar (or extend the line).
    let unsubscribe: (() => void) | undefined;
    if (live) {
      let last: Bar | null = bars?.at(-1) ? { ...bars.at(-1)! } : null;
      let lastLineTime = points?.at(-1)?.time ?? 0;
      // Tick bars: the newest tick already counted, so no tick is counted twice.
      let lastTickEpoch = last?.end ?? last?.time ?? 0;
      unsubscribe = live.subscribe(({ epoch, quote }) => {
        if (lineSeries) {
          if (epoch < lastLineTime) return;
          lastLineTime = epoch;
          lineSeries.update({ time: epoch as UTCTimestamp, value: quote });
          return;
        }
        if (!candleSeries) return;
        if (ticksPerBar) {
          // Same rule as the server: N ticks per bar, restarting at each block.
          if (epoch <= lastTickEpoch) return;
          lastTickEpoch = epoch;
          const block = Math.floor(epoch / TICK_BAR_BLOCK_SEC);
          const sameBlock = last && Math.floor(last.time / TICK_BAR_BLOCK_SEC) === block;
          if (!last || !sameBlock || (last.ticks ?? ticksPerBar) >= ticksPerBar) last = { time: epoch, open: quote, high: quote, low: quote, close: quote, ticks: 1 };
          else last = { ...last, high: Math.max(last.high, quote), low: Math.min(last.low, quote), close: quote, ticks: (last.ticks ?? 0) + 1 };
          candleSeries.update({ time: last.time as UTCTimestamp, open: last.open, high: last.high, low: last.low, close: last.close });
          return;
        }
        if (!secondsPerBar) return;
        const bucket = Math.floor(epoch / secondsPerBar) * secondsPerBar;
        if (last && bucket < last.time) return; // never rewrite closed history
        if (!last || bucket > last.time) last = { time: bucket, open: quote, high: quote, low: quote, close: quote };
        else last = { ...last, high: Math.max(last.high, quote), low: Math.min(last.low, quote), close: quote };
        candleSeries.update({ ...last, time: last.time as UTCTimestamp });
      });
    }

    return () => {
      unsubscribe?.();
      chartRef.current = null;
      chart.remove();
    };
  }, [bars, points, levels, decimals, height, demo, live, secondsPerBar, ticksPerBar, extraMarkers, overlays]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !focusTime || !bars?.length) return;
    const idx = bars.findIndex((b) => b.time >= focusTime);
    if (idx < 0) return;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, idx - 40), to: Math.min(bars.length + 5, idx + 25) });
  }, [focusTime, bars]);

  return <div ref={ref} style={{ height }} className="w-full" />;
}
