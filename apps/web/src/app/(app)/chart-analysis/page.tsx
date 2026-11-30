"use client";

import clsx from "clsx";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ImageUp } from "lucide-react";
import { timeframesFor } from "@ict/core";
import { analyze, multiTimeframe, type Analysis, type MultiTimeframe } from "@ict/ict-engine";
import { NATIVE_GRANULARITY, type DiscoveredInstrument } from "@ict/market-data";
import { useMarket } from "@/lib/market-context";
import { useDataMode } from "@/lib/data-mode";
import { api, openTickStream, type CandlesResponse } from "@/lib/api";
import { initialSymbol, searchNow } from "@/lib/deep-link";
import { demoChart, instrumentsFor } from "@/lib/demo-view";
import { buildOverlays, type Layer, type Overlays } from "@/lib/overlays";
import { SyntheticWorkspace } from "@/components/synthetic-workspace";
import { CandleChart, type LiveFeed } from "@/components/candle-chart";
import { EvidencePanel, LayerToggles, MtfPanel, StructureSummary } from "@/components/analysis-panels";
import Link from "next/link";
import { Badge, Card, PageHeader, ProvenanceTag } from "@/components/ui";

const MTF_TFS = ["M", "W", "D", "4H", "1H", "15M", "5M", "1M"];

function TimeframeBar({ tfs, tf, setTf }: { tfs: readonly string[]; tf: string; setTf: (t: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {tfs.map((t) => (
        <button key={t} onClick={() => setTf(t)} className={clsx("rounded-md px-2 py-1 text-xs font-medium", t === tf ? "bg-accent text-white" : "text-muted hover:bg-navy-800")}>{t}</button>
      ))}
    </div>
  );
}

function useLayers() {
  const [layers, setLayers] = useState<Set<Layer>>(new Set(["fvg", "ob", "structure", "liquidity", "pd"]));
  const toggle = (l: Layer) =>
    setLayers((s) => {
      const n = new Set(s);
      if (n.has(l)) n.delete(l);
      else n.add(l);
      return n;
    });
  return { layers, toggle };
}

interface ViewProps {
  header: ReactNode;
  banner?: ReactNode;
  footer: ReactNode;
  bars: Array<{ time: number; open: number; high: number; low: number; close: number }> | null;
  ticks?: Array<{ time: number; value: number }> | null;
  analysis: Analysis | null;
  mtf: MultiTimeframe | null;
  mtfNote?: string | null;
  decimals: number;
  demo?: boolean;
  live?: LiveFeed;
  secondsPerBar?: number;
  ticksPerBar?: number;
  extraMarkers?: Overlays["markers"];
  /** Shown at the top of the right-hand column. */
  aside?: ReactNode;
  status?: ReactNode;
}

function AnalysisView(p: ViewProps) {
  const { layers, toggle } = useLayers();
  const [focus, setFocus] = useState<number | null>(null);
  const overlays = useMemo(() => (p.analysis ? buildOverlays(p.analysis, layers) : undefined), [p.analysis, layers]);

  return (
    <>
      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">{p.header}</div>
        {!p.ticks && (
          <div className="flex items-center gap-2 border-b border-line px-4 py-2">
            <span className="text-[11px] text-faint">Overlays</span>
            <LayerToggles layers={layers} toggle={toggle} />
          </div>
        )}
        {p.banner}
        <div className="px-2 py-2">
          {p.status ??
            (p.ticks ? (
              <CandleChart points={p.ticks} decimals={p.decimals} live={p.live} />
            ) : p.bars ? (
              <CandleChart bars={p.bars} decimals={p.decimals} demo={p.demo} live={p.live} secondsPerBar={p.secondsPerBar} ticksPerBar={p.ticksPerBar} extraMarkers={p.extraMarkers} overlays={overlays} focusTime={focus} />
            ) : null)}
        </div>
        <p className="border-t border-line px-4 py-2 text-[11px] text-faint">{p.footer}</p>
      </Card>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1fr_360px]">
        <div className="space-y-4">
          {p.analysis ? (
            <EvidencePanel analysis={p.analysis} decimals={p.decimals} onFocus={setFocus} />
          ) : (
            <Card><p className="text-[13px] text-muted">{p.ticks ? "ICT analysis runs on candles, not raw ticks." : "No analysis yet."}</p></Card>
          )}
          <Card title="Screenshot analysis">
            <div className="flex flex-wrap items-center gap-3">
              <div className="grid h-12 w-12 place-items-center rounded-lg border border-dashed border-line-strong"><ImageUp className="h-5 w-5 text-faint" /></div>
              <p className="flex-1 text-xs text-muted">Upload a chart screenshot on the AI Analyst page. Results are labelled <span className="text-gold">AI VISUAL ESTIMATE</span> and never treated as exact prices or confirmed signals.</p>
              <Link href="/ai-analyst" className="rounded-md border border-line px-3 py-1.5 text-xs text-accent">Open AI Analyst</Link>
            </div>
          </Card>
        </div>
        <div className="space-y-4">
          {p.aside}
          {p.analysis && <StructureSummary analysis={p.analysis} decimals={p.decimals} />}
          {p.mtf ? <MtfPanel mtf={p.mtf} decimals={p.decimals} note={p.mtfNote} /> : <Card title="Multi-timeframe (top-down)"><p className="text-xs text-muted">{p.mtfNote ?? "Loading timeframes…"}</p></Card>}
        </div>
      </div>
    </>
  );
}

function LiveChart() {
  const { market } = useMarket();
  const tfs = timeframesFor(market);
  const [list, setList] = useState<DiscoveredInstrument[]>([]);
  const [symbol, setSymbol] = useState("");
  const [tf, setTf] = useState("1H");
  const [series, setSeries] = useState<CandlesResponse | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [ticks, setTicks] = useState<Array<{ time: number; value: number }> | null>(null);
  const [mtf, setMtf] = useState<MultiTimeframe | null>(null);
  const [mtfNote, setMtfNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .instruments(market)
      .then((r) => {
        if (!alive) return;
        setList(r.instruments);
        setSymbol(initialSymbol(r.instruments, searchNow()));
      })
      .catch((e: Error) => alive && setError(e.message));
    if (!timeframesFor(market).includes(tf)) setTf("1H");
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market]);

  useEffect(() => {
    if (!symbol) return;
    let alive = true;
    setLoading(true);
    setError(null);
    const job =
      tf === "Ticks"
        ? api.ticks(symbol, 1000).then((r) => {
            if (!alive) return;
            setTicks(r.ticks.map((t) => ({ time: t.epoch, value: t.quote })));
            setSeries(null);
            setAnalysis(null);
          })
        : api.analysis(symbol, tf, 300).then((r) => {
            if (!alive) return;
            setSeries(r.series);
            setAnalysis(r.analysis);
            setNotes(r.notes);
            setTicks(null);
          });
    job.catch((e: Error) => alive && setError(e.message)).finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [symbol, tf]);

  useEffect(() => {
    if (!symbol) return;
    let alive = true;
    setMtf(null);
    setMtfNote(null);
    api
      .mtf(symbol)
      .then((r) => {
        if (!alive) return;
        setMtf(r.mtf);
        setMtfNote([r.stale ? "Some timeframes use stored (stale) bars." : null, r.missing.length ? `Missing: ${r.missing.map((m) => m.timeframe).join(", ")}.` : null].filter(Boolean).join(" ") || null);
      })
      .catch((e: Error) => alive && setMtfNote(`Multi-timeframe view unavailable: ${e.message}`));
    return () => {
      alive = false;
    };
  }, [symbol]);

  const inst = list.find((i) => i.apiSymbol === symbol);
  const decimals = series?.decimals ?? inst?.decimals ?? 5;
  const native = tf in NATIVE_GRANULARITY;
  const live: LiveFeed | undefined = useMemo(
    () => (symbol && (native || tf === "Ticks") && series?.provenance !== "stale" ? { subscribe: (cb) => openTickStream([symbol], (t) => cb(t)) } : undefined),
    [symbol, native, tf, series?.provenance],
  );
  const lastBar = series?.candles.at(-1);

  return (
    <AnalysisView
      header={
        <>
          <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className="max-w-56 rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none">
            {list.map((i) => <option key={i.apiSymbol} value={i.apiSymbol}>{i.name}</option>)}
          </select>
          <TimeframeBar tfs={tfs} tf={tf} setTf={setTf} />
          <div className="ml-auto flex items-center gap-2">
            {series && <ProvenanceTag p={series.provenance === "stale" ? "stale" : series.provenance === "aggregated" ? "aggregated" : "historical"} />}
            {ticks && <Badge>RAW TICKS</Badge>}
            {live && <Badge tone="bull">Live updates</Badge>}
          </div>
        </>
      }
      banner={
        <>
          {series?.warning && <p className="border-b border-line bg-gold-soft px-4 py-2 text-xs text-gold">{series.warning}</p>}
          {notes.map((n) => <p key={n} className="border-b border-line px-4 py-2 text-xs text-muted">{n}</p>)}
        </>
      }
      status={error ? <div className="grid h-[420px] place-items-center text-center text-[13px] text-bear">{error}</div> : loading && !series && !ticks ? <div className="grid h-[420px] place-items-center text-[13px] text-muted">Loading from Deriv…</div> : undefined}
      bars={series?.candles ?? null}
      ticks={ticks}
      analysis={analysis}
      mtf={mtf}
      mtfNote={mtfNote}
      decimals={decimals}
      live={live}
      secondsPerBar={NATIVE_GRANULARITY[tf]}
      footer={`${tf === "W" || tf === "M" ? "Weekly and monthly candles are aggregated from Deriv daily candles. " : ""}${lastBar && !lastBar.complete ? "The last bar is still forming and is excluded from analysis. " : ""}Overlays show only what was known at the last closed bar.`}
    />
  );
}

function DemoChart() {
  const { market } = useMarket();
  const instruments = instrumentsFor(market);
  const tfs = timeframesFor(market).filter((t) => t !== "Ticks");
  const [name, setName] = useState(instruments[0]!.name);
  const [tf, setTf] = useState("1H");

  useEffect(() => {
    setName(instrumentsFor(market)[0]!.name);
    if (!timeframesFor(market).includes(tf)) setTf("1H");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market]);

  const inst = instruments.find((i) => i.name === name) ?? instruments[0]!;
  const { series, analysis } = useMemo(() => {
    const s = demoChart(inst.name, inst.price, inst.decimals, tf).series;
    return { series: s, analysis: analyze({ bars: s.candles, timeframe: tf }) };
  }, [inst.name, inst.price, inst.decimals, tf]);
  const mtf = useMemo(
    () => multiTimeframe(MTF_TFS.map((t) => analyze({ bars: demoChart(inst.name, inst.price, inst.decimals, t).series.candles, timeframe: t }))),
    [inst.name, inst.price, inst.decimals],
  );

  return (
    <AnalysisView
      header={
        <>
          <select value={inst.name} onChange={(e) => setName(e.target.value)} className="rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none">
            {instruments.map((i) => <option key={i.name}>{i.name}</option>)}
          </select>
          <TimeframeBar tfs={tfs} tf={tf} setTf={setTf} />
          <div className="ml-auto"><ProvenanceTag p="demo" /></div>
        </>
      }
      bars={series.candles}
      analysis={analysis}
      mtf={mtf}
      mtfNote="Demo data: the real engine is running on generated candles."
      decimals={inst.decimals}
      demo
      footer="Demo candles analysed by the real ICT engine. Sign in with the API running to analyse Deriv data."
    />
  );
}

function LiveOrSynthetic() {
  const { market } = useMarket();
  return market === "deriv" ? <SyntheticWorkspace View={AnalysisView} /> : <LiveChart />;
}

export type AnalysisViewComponent = typeof AnalysisView;
export type AnalysisViewProps = ViewProps;

export default function ChartAnalysisPage() {
  const { mode, reason, feed } = useDataMode();
  return (
    <>
      <PageHeader
        title="Chart analysis"
        subtitle={
          mode === "live"
            ? feed?.state === "connected"
              ? "Real Deriv candles analysed with the ICT engine. Every label shows its evidence."
              : `Signed in, but the Deriv feed is ${feed?.state ?? "not connected"}. Stored candles are analysed if any exist, labelled stale.`
            : `Showing demo data: ${reason ?? "checking connection"}.`
        }
      />
      {mode === "live" ? <LiveOrSynthetic /> : <DemoChart />}
    </>
  );
}
