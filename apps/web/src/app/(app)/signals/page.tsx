"use client";

import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import { analyze, multiTimeframe } from "@ict/ict-engine";
import { MODELS, strategiesFor, toDerivStatus, type ModelResult } from "@ict/ict-models";
import type { DiscoveredInstrument } from "@ict/market-data";
import { useMarket } from "@/lib/market-context";
import { useDataMode } from "@/lib/data-mode";
import { initialSymbol, searchNow } from "@/lib/deep-link";
import { api } from "@/lib/api";
import { demoChart, instrumentsFor } from "@/lib/demo-view";
import { ModelCard } from "@/components/model-card";
import { Card, PageHeader, ProvenanceTag } from "@/components/ui";

const ORDER = ["Confirmed setup", "Active trade", "Awaiting confirmation", "Potential setup", "Monitoring", "Waiting for setup", "Target reached", "Stop loss reached", "Setup invalidated", "No trade"];

function StatusFilter({ statuses, value, onChange, counts }: { statuses: readonly string[]; value: string; onChange: (s: string) => void; counts: Record<string, number> }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1.5">
      {["All", ...statuses].map((s) => (
        <button key={s} onClick={() => onChange(s)} className={clsx("rounded-full border px-3 py-1 text-xs", value === s ? "border-accent bg-accent-soft text-ink" : "border-line text-muted hover:text-ink")}>
          {s} {s !== "All" && counts[s] ? <span className="text-faint">{counts[s]}</span> : null}
        </button>
      ))}
    </div>
  );
}

function Results({ results, instrument, decimals, demo, excluded }: { results: Array<ModelResult & { derivStatus?: string }>; instrument: string; decimals: number; demo?: boolean; excluded?: Array<{ modelId: string; modelName: string; reason: string }> }) {
  const { market, features } = useMarket();
  const [status, setStatus] = useState("All");
  const shown = (r: ModelResult & { derivStatus?: string }) => (market === "deriv" ? (r.derivStatus ?? toDerivStatus(r.status)) : r.status);
  const counts = results.reduce<Record<string, number>>((m, r) => ((m[shown(r)] = (m[shown(r)] ?? 0) + 1), m), {});
  const list = results.filter((r) => status === "All" || shown(r) === status).sort((a, b) => ORDER.indexOf(shown(a)) - ORDER.indexOf(shown(b)));
  return (
    <>
      <StatusFilter statuses={features.statuses} value={status} onChange={setStatus} counts={counts} />
      <div className="space-y-3">
        {list.map((r) => <ModelCard key={r.modelId} r={r} instrument={instrument} decimals={decimals} demo={demo} derivStatus={market === "deriv" ? shown(r) : undefined} />)}
        {excluded && excluded.length > 0 && (
          <p className="px-1 text-[11px] text-faint">
            Not used on this family: {excluded.map((e) => `${e.modelName} (${e.reason})`).join("; ")}
          </p>
        )}
        {list.length === 0 && <p className="rounded-xl border border-line px-4 py-8 text-center text-[13px] text-muted">No models with status “{status}”.</p>}
      </div>
    </>
  );
}

function LiveSignals() {
  const { market } = useMarket();
  const [list, setList] = useState<DiscoveredInstrument[]>([]);
  const [symbol, setSymbol] = useState("");
  const [data, setData] = useState<{ results: Array<ModelResult & { derivStatus?: string }>; excluded?: Array<{ modelId: string; modelName: string; reason: string }>; asOf: number | null; stale: boolean; missing: Array<{ timeframe: string }> } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .instruments(market)
      .then((r) => alive && (setList(r.instruments), setSymbol(initialSymbol(r.instruments, searchNow()))))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [market]);

  useEffect(() => {
    if (!symbol) return;
    let alive = true;
    setData(null);
    setError(null);
    const load = () =>
      api
        .setups(symbol)
        .then((r) => alive && setData(r))
        .catch((e: Error) => alive && setError(e.message));
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [symbol]);

  const inst = list.find((i) => i.apiSymbol === symbol);
  return (
    <>
      <Card padded={false} className="mb-4">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
          <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className="max-w-60 rounded-md border border-line bg-navy-950 px-2 py-1.5 outline-none">
            {list.map((i) => <option key={i.apiSymbol} value={i.apiSymbol}>{i.name}</option>)}
          </select>
          <span className="text-xs text-muted">{market === "deriv" ? "The strategies for this index's family" : "All seven models"}, re-evaluated every minute on closed bars.</span>
          <span className="ml-auto">{data && <ProvenanceTag p={data.stale ? "stale" : "historical"} />}</span>
        </div>
        {data && data.missing.length > 0 && <p className="border-t border-line px-4 py-2 text-xs text-gold">Missing timeframes: {data.missing.map((m) => m.timeframe).join(", ")}.</p>}
      </Card>
      {error ? <Card><p className="text-[13px] text-bear">{error}</p></Card> : !data ? <Card><p className="text-[13px] text-muted">Evaluating models…</p></Card> : <Results results={data.results} excluded={data.excluded} instrument={inst?.name ?? symbol} decimals={inst?.decimals ?? 5} />}
    </>
  );
}

function DemoSignals() {
  const { market } = useMarket();
  const instruments = instrumentsFor(market);
  const [name, setName] = useState(instruments[0]!.name);
  useEffect(() => {
    setName(instrumentsFor(market)[0]!.name);
  }, [market]);
  const inst = instruments.find((i) => i.name === name) ?? instruments[0]!;
  const results = useMemo(() => {
    const series = (tf: string) => demoChart(inst.name, inst.price, inst.decimals, tf).series.candles;
    const tfs = ["M", "W", "D", "4H", "1H", "15M", "5M"];
    const analyses = Object.fromEntries(tfs.map((tf) => [tf, analyze({ bars: series(tf), timeframe: tf })]));
    const mtf = multiTimeframe(Object.values(analyses));
    const family = market === "deriv" ? (/boom|crash/i.test(inst.name) ? "boom-crash" : /jump/i.test(inst.name) ? "jump" : /step/i.test(inst.name) ? "step" : "volatility") : null;
    const models = market === "deriv" ? strategiesFor(family).applicable.map((s) => s.model) : MODELS;
    return models.map((m) => {
      const tf = m.entryTimeframe === "15M" ? "15M" : "5M";
      return m.evaluate({ market, entry: analyses[tf]!, entryBars: series(tf), context: analyses["1H"]!, mtf, synthetic: family ? { symbol: inst.name.toUpperCase(), family } : undefined });
    });
  }, [inst.name, inst.price, inst.decimals, market]);

  return (
    <>
      <Card padded={false} className="mb-4">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
          <select value={inst.name} onChange={(e) => setName(e.target.value)} className="rounded-md border border-line bg-navy-950 px-2 py-1.5 outline-none">
            {instruments.map((i) => <option key={i.name}>{i.name}</option>)}
          </select>
          <span className="text-xs text-muted">The real models running on demo candles.</span>
          <span className="ml-auto"><ProvenanceTag p="demo" /></span>
        </div>
      </Card>
      <Results results={results} instrument={inst.name} decimals={inst.decimals} demo />
    </>
  );
}

export default function SignalsPage() {
  const { market } = useMarket();
  const { mode, reason } = useDataMode();
  return (
    <>
      <PageHeader
        title="ICT trading signals"
        subtitle={
          mode === "live"
            ? market === "forex"
              ? "Each model is a checklist. Confirmed only when every required condition passes, including reward-to-risk."
              : "Synthetic indices: Monitoring, Confirmed setup or No trade. Confirmed means the conditions were met, not that the model is validated."
            : `Showing demo data: ${reason ?? "checking connection"}.`
        }
      />
      {mode === "live" ? <LiveSignals /> : <DemoSignals />}
    </>
  );
}
