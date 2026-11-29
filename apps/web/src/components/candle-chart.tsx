"use client";

import { useEffect, useRef } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  createTextWatermark,
  type UTCTimestamp,
} from "lightweight-charts";
import type { DemoSeries } from "@ict/demo-data";

export interface ChartLevel {
  price: number;
  label: string;
  kind: "bsl" | "ssl" | "fvg" | "ob" | "pd" | "entry" | "stop" | "tp";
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

export function CandleChart({ series, levels = [], decimals, height = 420 }: { series: DemoSeries; levels?: ChartLevel[]; decimals: number; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = createChart(el, {
      height,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#94a0b8", fontSize: 11 },
      grid: { vertLines: { color: "#18233b" }, horzLines: { color: "#18233b" } },
      rightPriceScale: { borderColor: "#222c42" },
      timeScale: { borderColor: "#222c42", timeVisible: true },
      crosshair: { mode: CrosshairMode.Normal },
      autoSize: true,
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "#34b67a",
      downColor: "#e2555a",
      borderVisible: false,
      wickUpColor: "#34b67a",
      wickDownColor: "#e2555a",
      priceFormat: { type: "price", precision: decimals, minMove: 10 ** -decimals },
    });
    candles.setData(series.candles.map((c) => ({ ...c, time: c.time as UTCTimestamp })));
    for (const l of levels) {
      candles.createPriceLine({
        price: l.price,
        color: LEVEL_COLOR[l.kind],
        lineWidth: 1,
        lineStyle: l.kind === "pd" ? LineStyle.Dotted : LineStyle.Dashed,
        axisLabelVisible: true,
        title: l.label,
      });
    }
    // Watermark keeps demo candles from ever passing for real data.
    createTextWatermark(chart.panes()[0]!, {
      horzAlign: "center",
      vertAlign: "center",
      lines: [
        { text: "DEMO DATA", color: "rgba(214,170,75,0.18)", fontSize: 44, fontStyle: "bold" },
        { text: "not real prices", color: "rgba(214,170,75,0.18)", fontSize: 16 },
      ],
    });
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [series, levels, decimals, height]);

  return <div ref={ref} style={{ height }} className="w-full" />;
}
