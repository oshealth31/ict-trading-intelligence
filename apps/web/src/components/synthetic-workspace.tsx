"use client";

import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import { familyProfile, type DerivFamily } from "@ict/core";
import type { Analysis, MultiTimeframe } from "@ict/ict-engine";
import { NATIVE_GRANULARITY, tickBarBlockSec } from "@ict/market-data";
import { api, openTickStream, type CandlesResponse, type ConceptValidationResponse, type SyntheticCatalogue } from "@/lib/api";
import { ConceptHistory } from "./concept-history";
import { liveBarSpec, suddenMoveMarkers, suddenMoves, SUDDEN_MOVE_FAMILIES, SYNTH_TIMEFRAME_GROUPS } from "@/lib/synthetic";
import type { LiveFeed } from "./candle-chart";
import { Badge, Card, ProvenanceTag } from "./ui";
import type { AnalysisViewComponent } from "@/app/(app)/chart-analysis/page";

type Inst = SyntheticCatalogue["families"][number]["instruments"][number] & { family: string; familyLabel: string };

const STORE_KEY = "ict:synth-workspace";

function remembered(): { symbol?: string; tf?: string } {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as { symbol?: string; tf?: string };
  } catch {
    return {};
  }
}

function remember(v: { symbol: string; tf: string }) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(v));
  } catch {
    /* storage unavailable: nothing to keep */
  }
}

function footerFor(tf: string, tickReport?: CandlesResponse["tickReport"]): string {
  const kept = tickReport ? ` Built from ${tickReport.kept.toLocaleString()} ticks.` : "";
  if (tf === "Ticks") return "Raw ticks as received from Deriv, one point per tick. ICT analysis runs on bars.";
  if (tf.endsWith("T")) return `Each bar holds ${tf.slice(0, -1)} ticks, counted from fixed UTC boundaries (every ${tickBarBlockSec(Number(tf.slice(0, -1))) / 3600} h for this size) so closed bars never change; a block's last bar may be shorter.${kept} Overlays use closed bars only.`;
  if (tf.endsWith("S")) return `Seconds bars built from ticks on fixed UTC boundaries; a period with no ticks has no bar.${kept} Overlays use closed bars only.`;
  if (tf === "W" || tf === "M") return "Weekly and monthly bars are built from Deriv daily candles. Overlays use closed bars only.";
  return "Deriv candles. Overlays use closed bars only; the forming bar is shown but never analysed.";
}

/** Chart workspace for Deriv synthetic indices: no Forex sessions, family-aware. */
export function SyntheticWorkspace({ View }: { View: AnalysisViewComponent }) {
  const [catalogue, setCatalogue] = useState<SyntheticCatalogue | null>(null);
  const [catError, setCatError] = useState<string | null>(null);
  const [symbol, setSymbol] = useState("");
  const [tf, setTf] = useState("1M");
  const [series, setSeries] = useState<CandlesResponse | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [ticks, setTicks] = useState<Array<{ time: number; value: number }> | null>(null);
  const [mtf, setMtf] = useState<MultiTimeframe | null>(null);
  const [mtfNote, setMtfNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showMoves, setShowMoves] = useState<boolean | null>(null);
  const [concepts, setConcepts] = useState<ConceptValidationResponse | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .catalogue()
      .then((c) => {
        if (!alive) return;
        setCatalogue(c);
        const all = c.families.flatMap((f) => f.instruments.map((i) => i.apiSymbol));
        const saved = remembered();
        setSymbol(saved.symbol && all.includes(saved.symbol) ? saved.symbol : all.includes("R_75") ? "R_75" : (all[0] ?? ""));
        const allTfs = SYNTH_TIMEFRAME_GROUPS.flatMap((g) => g.tfs);
        if (saved.tf && allTfs.includes(saved.tf)) setTf(saved.tf);
      })
      .catch((e: Error) => alive && setCatError(e.message));
    return () => {
      alive = false;
    };
  }, []);

  const instruments: Inst[] = useMemo(
    () => (catalogue?.families ?? []).flatMap((f) => f.instruments.map((i) => ({ ...i, family: f.family, familyLabel: f.label }))),
    [catalogue],
  );
  const inst = instruments.find((i) => i.apiSymbol === symbol);
  const profile = inst ? familyProfile(inst.family as DerivFamily) : null;
  const movesOn = showMoves ?? (inst ? SUDDEN_MOVE_FAMILIES.has(inst.family) : false);

  useEffect(() => {
    if (symbol) remember({ symbol, tf });
  }, [symbol, tf]);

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
            setNotes([]);
          })
        : api.analysis(symbol, tf, 300).then((r) => {
            if (!alive) return;
            setSeries(r.series);
            setAnalysis(r.analysis);
            setNotes(r.notes);
            setConcepts(r.conceptValidation ?? null);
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

  const spec = liveBarSpec(tf, NATIVE_GRANULARITY);
  const canLive = tf === "Ticks" || !!spec.secondsPerBar || !!spec.ticksPerBar;
  const live: LiveFeed | undefined = useMemo(
    () => (symbol && canLive && series?.provenance !== "stale" && inst?.openNow !== false ? { subscribe: (cb) => openTickStream([symbol], (t) => cb(t)) } : undefined),
    [symbol, canLive, series?.provenance, inst?.openNow],
  );
  const moves = useMemo(() => (series && movesOn ? suddenMoves(series.candles) : []), [series, movesOn]);
  const extraMarkers = useMemo(() => (moves.length ? suddenMoveMarkers(moves) : undefined), [moves]);
  const decimals = series?.decimals ?? inst?.decimals ?? 2;

  if (catError) return <Card><p className="text-[13px] text-bear">The synthetic list could not be loaded: {catError}</p></Card>;

  const header = (
    <div className="flex w-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <select value={symbol} onChange={(e) => setSymbol(e.target.value)} aria-label="Synthetic index" className="max-w-64 rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none">
          {(catalogue?.families ?? []).map((f) => (
            <optgroup key={f.family} label={`${f.label} (${f.count})`}>
              {f.instruments.map((i) => (
                <option key={i.apiSymbol} value={i.apiSymbol}>
                  {i.name}
                  {i.isSuspended ? " · suspended" : i.openNow === false ? " · closed" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <div className="ml-auto flex items-center gap-2">
          {series && <ProvenanceTag p={series.provenance === "stale" ? "stale" : series.provenance === "aggregated" ? "aggregated" : "historical"} />}
          {ticks && <Badge>RAW TICKS</Badge>}
          {live && <Badge tone="bull">Live updates</Badge>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {SYNTH_TIMEFRAME_GROUPS.map((g) => (
          <div key={g.label} className="flex flex-wrap items-center gap-1">
            <span className="text-[10px] uppercase tracking-wide text-faint">{g.label}</span>
            {g.tfs.map((t) => (
              <button key={t} onClick={() => setTf(t)} className={clsx("rounded-md px-2 py-1 text-xs font-medium", t === tf ? "bg-accent text-white" : "text-muted hover:bg-navy-800")}>
                {t === "Ticks" ? "Line" : t}
              </button>
            ))}
          </div>
        ))}
        {!ticks && (
          <label className="ml-auto flex items-center gap-1.5 text-[11px] text-muted">
            <input type="checkbox" checked={movesOn} onChange={(e) => setShowMoves(e.target.checked)} />
            Past sudden moves
          </label>
        )}
      </div>
    </div>
  );

  const banner = (
    <>
      {inst?.openNow === false && <p className="border-b border-line bg-gold-soft px-4 py-2 text-xs text-gold">Closed now{inst.hours ? ` (${inst.hours})` : ""}. Bars resume when it reopens; the closed period is not filled in.</p>}
      {inst?.isSuspended && <p className="border-b border-line bg-gold-soft px-4 py-2 text-xs text-gold">Deriv lists this index as suspended. Analysis is shown for reference only.</p>}
      {series?.warning && <p className="border-b border-line bg-gold-soft px-4 py-2 text-xs text-gold">{series.warning}</p>}
      {movesOn && moves.length > 0 && (
        <p className="border-b border-line px-4 py-2 text-xs text-muted">
          {moves.length} past sudden move{moves.length > 1 ? "s" : ""} marked (bar range at least 6× the usual). Their timing is random; nothing here predicts the next one.
        </p>
      )}
      {notes.map((n) => <p key={n} className="border-b border-line px-4 py-2 text-xs text-muted">{n}</p>)}
    </>
  );

  const aside = inst && profile && (
    <>
    <Card title={inst.familyLabel}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
        <dt className="text-faint">Symbol</dt>
        <dd className="num">{inst.apiSymbol} · {inst.decimals} dp</dd>
        <dt className="text-faint">Hours</dt>
        <dd>{inst.hours ?? "Not available"}{inst.openNow === true ? " · open now" : inst.openNow === false ? " · closed now" : ""}</dd>
      </dl>
      <p className="mt-3 text-[11px] uppercase tracking-wide text-faint">What to watch</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[12px] text-muted">
        {profile.focus.map((f) => <li key={f}>{f}</li>)}
      </ul>
      {profile.cautions.map((c) => <p key={c} className="mt-2 text-[11px] text-gold">{c}</p>)}
      <p className="mt-2 text-[11px] text-faint">No Forex sessions or kill zones apply to synthetic indices. Liquidity means chart levels only.</p>
    </Card>
    {tf !== "Ticks" && <ConceptHistory symbol={inst.apiSymbol} tf={tf} initial={concepts} />}
    </>
  );

  return (
    <View
      header={header}
      banner={banner}
      status={
        !catalogue ? (
          <div className="grid h-[420px] place-items-center text-[13px] text-muted">Loading the synthetic list…</div>
        ) : error ? (
          <div className="grid h-[420px] place-items-center px-4 text-center text-[13px] text-bear">{error}</div>
        ) : loading && !series && !ticks ? (
          <div className="grid h-[420px] place-items-center text-[13px] text-muted">Loading from Deriv…</div>
        ) : undefined
      }
      bars={series?.candles ?? null}
      ticks={ticks}
      analysis={analysis}
      mtf={mtf}
      mtfNote={mtfNote}
      decimals={decimals}
      live={live}
      secondsPerBar={spec.secondsPerBar}
      ticksPerBar={spec.ticksPerBar}
      extraMarkers={extraMarkers}
      aside={aside}
      footer={footerFor(tf, series?.tickReport)}
    />
  );
}
