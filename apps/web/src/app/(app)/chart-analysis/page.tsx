"use client";

import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, ImageUp } from "lucide-react";
import { timeframesFor } from "@ict/core";
import { useMarket } from "@/lib/market-context";
import { demoChart, instrumentsFor } from "@/lib/demo-view";
import { CandleChart } from "@/components/candle-chart";
import { Badge, Card, PageHeader, ProvenanceTag, StageNotice } from "@/components/ui";

const DETECTIONS = [
  { name: "Buy-side liquidity", tf: "1H", rule: "Two swing highs within 0.1 × ATR(14)", confirmed: "When the second swing is confirmed (n = 2 bars later)", candles: "#142, #161" },
  { name: "Sell-side liquidity", tf: "1H", rule: "Range low; swing low confirmed by fractal n = 2", confirmed: "Bar #98 + 2", candles: "#98" },
  { name: "Bullish FVG", tf: "1H", rule: "Low of candle 3 > high of candle 1; size ≥ 0.25 × ATR", confirmed: "Close of candle 3", candles: "#120–#122" },
  { name: "Bearish order block", tf: "1H", rule: "Last up-candle before displacement that broke structure", confirmed: "Close of breaking candle", candles: "#151 (OB), #153 (break)" },
  { name: "Equilibrium (50%)", tf: "4H", rule: "Midpoint of last confirmed swing high and swing low", confirmed: "Both swings confirmed", candles: "Range #40–#161" },
];

export default function ChartAnalysisPage() {
  const { market } = useMarket();
  const instruments = instrumentsFor(market);
  const tfs = timeframesFor(market);
  const [name, setName] = useState(instruments[0]!.name);
  const [tf, setTf] = useState("1H");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    setName(instrumentsFor(market)[0]!.name);
    if (!timeframesFor(market).includes(tf)) setTf("1H");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market]);

  const inst = instruments.find((i) => i.name === name) ?? instruments[0]!;
  const { series, levels } = useMemo(() => demoChart(inst.name, inst.price, inst.decimals, tf), [inst.name, inst.price, inst.decimals, tf]);

  return (
    <>
      <PageHeader title="Chart analysis" subtitle="ICT overlays with the evidence behind each label." actions={<ProvenanceTag p="demo" />} />
      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <select value={inst.name} onChange={(e) => setName(e.target.value)} className="rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none">
            {instruments.map((i) => <option key={i.name}>{i.name}</option>)}
          </select>
          <div className="flex flex-wrap gap-1">
            {tfs.map((t) => (
              <button key={t} onClick={() => setTf(t)} className={clsx("rounded-md px-2 py-1 text-xs font-medium", t === tf ? "bg-accent text-white" : "text-muted hover:bg-navy-800")}>{t}</button>
            ))}
          </div>
          <div className="ml-auto flex flex-wrap gap-1.5 text-[11px]">
            <Badge tone="bull">BSL</Badge><Badge tone="bear">SSL</Badge><Badge tone="accent">FVG</Badge><Badge tone="gold">OB</Badge><Badge>EQ</Badge>
          </div>
        </div>
        <div className="px-2 py-2">
          <CandleChart series={series} levels={levels} decimals={inst.decimals} />
        </div>
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Detected concepts" className="lg:col-span-2" padded={false}>
          <ul className="divide-y divide-line">
            {DETECTIONS.map((d) => (
              <li key={d.name}>
                <button onClick={() => setOpen(open === d.name ? null : d.name)} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13px]">
                  <ChevronRight className={clsx("h-4 w-4 text-faint transition-transform", open === d.name && "rotate-90")} />
                  <span className="flex-1">{d.name}</span>
                  <Badge>{d.tf}</Badge>
                  <span className="text-xs text-accent">Inspect evidence</span>
                </button>
                {open === d.name && (
                  <dl className="grid gap-1 px-11 pb-3 text-xs text-muted sm:grid-cols-[120px_1fr]">
                    <dt className="text-faint">Rule</dt><dd>{d.rule}</dd>
                    <dt className="text-faint">Confirmed at</dt><dd>{d.confirmed}</dd>
                    <dt className="text-faint">Candles</dt><dd>{d.candles}</dd>
                    <dt className="text-faint">Source</dt><dd>Illustrative layout. Real detections arrive with the ICT engine in Stage 4.</dd>
                  </dl>
                )}
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Screenshot analysis">
          <div className="grid place-items-center gap-2 rounded-lg border border-dashed border-line-strong px-4 py-8 text-center">
            <ImageUp className="h-6 w-6 text-faint" />
            <div className="text-[13px] text-muted">Upload a chart screenshot</div>
            <button disabled className="rounded-md border border-line px-3 py-1 text-xs text-faint">Choose image</button>
          </div>
          <p className="mt-3 text-xs text-muted">Results will be labelled <span className="text-gold">AI VISUAL ESTIMATE</span> and never treated as exact prices or confirmed signals.</p>
          <div className="mt-3"><StageNotice stage="Stage 6">Screenshot analysis connects with the AI analyst.</StageNotice></div>
        </Card>
      </div>
    </>
  );
}
