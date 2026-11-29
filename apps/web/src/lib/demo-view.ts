import { demoCandles, demoDerivInstruments, demoForexQuotes, type DemoSeries } from "@ict/demo-data";
import type { MarketKind } from "@ict/core";
import type { ChartLevel } from "@/components/candle-chart";

export interface InstrumentRow {
  name: string;
  price: number;
  decimals: number;
  changePct: number;
  bias: "Bullish" | "Bearish" | "Neutral";
  group: string;
}

export function instrumentsFor(market: MarketKind): InstrumentRow[] {
  if (market === "forex") {
    return demoForexQuotes.map((q) => ({ name: q.instrument, price: q.price, decimals: q.decimals, changePct: q.changePct, bias: q.bias, group: q.premiumDiscount }));
  }
  return demoDerivInstruments.map((d) => ({ name: d.name, price: d.price, decimals: d.decimals, changePct: d.changePct, bias: d.bias, group: d.family }));
}

const TF_SECONDS: Record<string, number> = { M: 2592000, W: 604800, D: 86400, "4H": 14400, "1H": 3600, "30M": 1800, "15M": 900, "5M": 300, "1M": 60, Ticks: 2 };

function hash(s: string) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** Demo series + demo ICT levels for the chart screen. */
export function demoChart(name: string, price: number, decimals: number, timeframe: string): { series: DemoSeries; levels: ChartLevel[] } {
  const step = timeframe === "Ticks" ? 0.0001 : timeframe.endsWith("M") && timeframe !== "M" ? 0.0003 : timeframe === "1H" || timeframe === "4H" ? 0.0007 : 0.004;
  const series = demoCandles({
    instrument: name,
    timeframe,
    count: 180,
    start: price,
    stepPct: step,
    decimals,
    seed: hash(name + timeframe),
    secondsPerBar: TF_SECONDS[timeframe] ?? 900,
  });
  // Rescale so the last close matches the instrument's demo quote.
  const last = series.candles.at(-1)?.close ?? price;
  const k = price / last;
  const rr = (v: number) => Math.round(v * k * 10 ** decimals) / 10 ** decimals;
  series.candles = series.candles.map((c) => ({ time: c.time, open: rr(c.open), high: rr(c.high), low: rr(c.low), close: rr(c.close) }));
  const highs = series.candles.map((c) => c.high);
  const lows = series.candles.map((c) => c.low);
  const hi = Math.max(...highs);
  const lo = Math.min(...lows);
  const mid = (hi + lo) / 2;
  const range = hi - lo;
  const r = (v: number) => Math.round(v * 10 ** decimals) / 10 ** decimals;
  const levels: ChartLevel[] = [
    { price: r(hi), label: "BSL (demo)", kind: "bsl" },
    { price: r(lo), label: "SSL (demo)", kind: "ssl" },
    { price: r(mid), label: "EQ 50%", kind: "pd" },
    { price: r(lo + range * 0.32), label: "FVG high (demo)", kind: "fvg" },
    { price: r(lo + range * 0.27), label: "FVG low (demo)", kind: "fvg" },
    { price: r(hi - range * 0.18), label: "Bearish OB (demo)", kind: "ob" },
  ];
  return { series, levels };
}
