"use client";

import clsx from "clsx";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bot, ImageUp, Send, TriangleAlert, User } from "lucide-react";
import { analyze, multiTimeframe } from "@ict/ict-engine";
import { MODELS, NO_TRADE_MESSAGE, strategiesFor, type ModelResult } from "@ict/ict-models";
import { buildFacts, engineSummary, type ScreenshotReading } from "@ict/ai-analyst";
import type { DiscoveredInstrument } from "@ict/market-data";
import { useMarket } from "@/lib/market-context";
import { useDataMode } from "@/lib/data-mode";
import { api } from "@/lib/api";
import { demoChart, instrumentsFor } from "@/lib/demo-view";
import { ModelCard } from "@/components/model-card";
import { Badge, Card, PageHeader, ProvenanceTag } from "@/components/ui";

const FOREX_QUESTIONS = ["What is the current market bias?", "Where is the liquidity?", "Has buy-side or sell-side liquidity been taken?", "Is there a valid market structure shift?", "Identify the relevant fair value gaps.", "Is price at a premium or discount?", "Is there a valid Silver Bullet setup?", "Should I consider a buy or sell?"];
const DERIV_QUESTIONS = ["What is the structure on this index?", "Where are the chart-based liquidity levels?", "Are there unfilled fair value gaps?", "Is any model confirmed here?", "Explain why there is or isn't a setup."];

interface Msg {
  role: "user" | "assistant";
  text: string;
  meta?: { source: string; model: string | null; warnings: string[]; recommendation: ModelResult | null; cited: Array<{ id: string; text: string }>; demo?: boolean };
}

/** Very small renderer: **bold**, "- " bullets, paragraphs. No HTML from the model is ever injected. */
function Rich({ text }: { text: string }) {
  const bold = (s: string): ReactNode[] => s.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith("**") && part.endsWith("**") ? <strong key={i} className="text-ink">{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>));
  const blocks = text.split(/\n{2,}/);
  return (
    <div className="space-y-2">
      {blocks.map((b, i) => {
        if (b.trim() === NO_TRADE_MESSAGE) return <p key={i} className="font-semibold text-gold">{b}</p>;
        // Group consecutive "- " lines into lists; other lines are paragraphs.
        const groups: Array<{ list: boolean; lines: string[] }> = [];
        for (const l of b.split("\n")) {
          const list = l.trim().startsWith("- ");
          const last = groups.at(-1);
          if (last && last.list === list) last.lines.push(list ? l.trim().slice(2) : l);
          else groups.push({ list, lines: [list ? l.trim().slice(2) : l] });
        }
        return (
          <div key={i} className="space-y-1">
            {groups.map((g, j) =>
              g.list ? (
                <ul key={j} className="list-disc space-y-0.5 pl-4">{g.lines.map((l, k) => <li key={k}>{bold(l)}</li>)}</ul>
              ) : (
                <p key={j}>{g.lines.map((l, k) => <Fragment key={k}>{k > 0 && <br />}{bold(l)}</Fragment>)}</p>
              ),
            )}
          </div>
        );
      })}
    </div>
  );
}

function Screenshot({ enabled }: { enabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState<ScreenshotReading | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function onFile(f: File) {
    setError(null);
    setReading(null);
    if (f.size > 5 * 1024 * 1024) return setError("Image must be under 5 MB.");
    setBusy(true);
    try {
      const b64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
        r.onerror = () => reject(new Error("Could not read the file"));
        r.readAsDataURL(f);
      });
      setReading(await api.aiScreenshot(b64, f.type, note));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Chart screenshot" action={<ProvenanceTag p="ai-estimate" />}>
      <p className="text-xs text-muted">The AI reads a screenshot and describes structure, liquidity and gaps. Everything it reads is an <span className="text-gold">estimate</span>, never market data or a confirmed signal.</p>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note (e.g. GBP/USD 15M)" className="mt-3 w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-xs outline-none placeholder:text-faint" />
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
      <button disabled={!enabled || busy} onClick={() => input.current?.click()} className="mt-2 flex w-full items-center justify-center gap-2 rounded-md border border-dashed border-line-strong py-3 text-xs text-muted hover:text-ink disabled:opacity-50">
        <ImageUp className="h-4 w-4" /> {busy ? "Reading…" : "Upload screenshot"}
      </button>
      {!enabled && <p className="mt-2 text-[11px] text-faint">Needs sign-in and an AI key on the server.</p>}
      {error && <p className="mt-2 text-xs text-bear">{error}</p>}
      {reading && (
        <div className="mt-3 space-y-2 rounded-lg border border-gold/30 bg-gold-soft/40 p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2"><Badge tone="gold">AI VISUAL ESTIMATE</Badge><Badge>{reading.signalStatus}</Badge><Badge>confidence: {reading.confidence}</Badge></div>
          {!reading.isChart && <p className="text-bear">This does not look like a readable chart.</p>}
          <p><span className="text-faint">Seen: </span>{[reading.instrument, reading.timeframe].filter(Boolean).join(" · ") || "instrument/timeframe not visible"}</p>
          <p><span className="text-faint">Structure: </span>{reading.structure}</p>
          <ul className="list-disc pl-4">{reading.observations.map((o) => <li key={o}>{o}</li>)}</ul>
          {reading.estimatedLevels.length > 0 && <p className="num"><span className="text-faint">Approximate levels: </span>{reading.estimatedLevels.map((l) => `${l.label} ${l.approxPrice}`).join(" · ")}</p>}
          <ul className="space-y-0.5 text-faint">{reading.caveats.map((c) => <li key={c}>• {c}</li>)}</ul>
        </div>
      )}
    </Card>
  );
}

function demoSheet(market: "forex" | "deriv", name: string, price: number, decimals: number) {
  const series = (tf: string) => demoChart(name, price, decimals, tf).series.candles;
  const tfs = ["M", "W", "D", "4H", "1H", "15M", "5M"];
  const analyses = Object.fromEntries(tfs.map((tf) => [tf, analyze({ bars: series(tf), timeframe: tf })]));
  const mtf = multiTimeframe(Object.values(analyses));
  const family = market === "deriv" ? (/boom|crash/i.test(name) ? "boom-crash" : /jump/i.test(name) ? "jump" : /step/i.test(name) ? "step" : "volatility") : null;
  const models = market === "deriv" ? strategiesFor(family).applicable.map((s) => s.model) : MODELS;
  const setups = models.map((m) => {
    const tf = m.entryTimeframe === "15M" ? "15M" : "5M";
    return m.evaluate({ market, entry: analyses[tf]!, entryBars: series(tf), context: analyses["1H"]!, mtf, synthetic: family ? { symbol: name.toUpperCase(), family } : undefined });
  });
  return buildFacts({ symbol: name, instrument: name, market, decimals, mtf, analyses: ["D", "4H", "1H", "15M", "5M"].map((tf) => analyses[tf]!), lastClose: series("5M").at(-1)!.close, setups });
}

export default function AiAnalystPage() {
  const { market } = useMarket();
  const { mode, reason } = useDataMode();
  const live = mode === "live";
  const [instruments, setInstruments] = useState<Array<{ value: string; label: string; decimals: number; price?: number }>>([]);
  const [symbol, setSymbol] = useState("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState<{ configured: boolean; model: string | null } | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMsgs([]);
    if (live) {
      api.instruments(market).then((r) => {
        const list = r.instruments.map((i: DiscoveredInstrument) => ({ value: i.apiSymbol, label: i.name, decimals: i.decimals }));
        setInstruments(list);
        setSymbol(list[0]?.value ?? "");
      }).catch(() => setInstruments([]));
      api.aiStatus().then(setAi).catch(() => setAi(null));
    } else {
      const list = instrumentsFor(market).map((i) => ({ value: i.name, label: i.name, decimals: i.decimals, price: i.price }));
      setInstruments(list);
      setSymbol(list[0]!.value);
    }
  }, [market, live]);

  useEffect(() => {
    // Braces matter: scrollIntoView can return a Promise in newer browsers.
    void end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [msgs]);

  const inst = useMemo(() => instruments.find((i) => i.value === symbol), [instruments, symbol]);
  const questions = market === "forex" ? FOREX_QUESTIONS : DERIV_QUESTIONS;

  async function send(text: string) {
    if (!text.trim() || !symbol || busy) return;
    const history = msgs.map((m) => ({ role: m.role, text: m.text }));
    setMsgs((m) => [...m, { role: "user", text }]);
    setQ("");
    setBusy(true);
    try {
      if (live) {
        const r = await api.aiAsk(symbol, text, history);
        setMsgs((m) => [...m, { role: "assistant", text: r.answer, meta: { source: r.source, model: r.model, warnings: r.warnings, recommendation: r.recommendation, cited: r.citedFacts } }]);
      } else {
        const sheet = demoSheet(market, inst!.label, inst!.price!, inst!.decimals);
        setMsgs((m) => [...m, { role: "assistant", text: engineSummary(sheet), meta: { source: "engine-summary", model: null, warnings: ["Demo data: this is the automatic engine summary on generated candles. No AI was called."], recommendation: null, cited: sheet.facts, demo: true } }]);
      }
    } catch (e) {
      setMsgs((m) => [...m, { role: "assistant", text: e instanceof Error ? e.message : "Request failed", meta: { source: "error", model: null, warnings: [], recommendation: null, cited: [] } }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="AI trading analyst"
        subtitle={live ? "Explains what the engine found. It can only quote engine prices and can only recommend a setup the engine confirmed." : `Showing demo data: ${reason ?? "checking connection"}.`}
        actions={live ? <Badge tone={ai?.configured ? "bull" : "gold"}>{ai?.configured ? `AI: ${ai.model}` : "AI not configured: engine summary only"}</Badge> : <ProvenanceTag p="demo" />}
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card padded={false}>
          <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
            <select value={symbol} onChange={(e) => { setSymbol(e.target.value); setMsgs([]); }} className="max-w-60 rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none">
              {instruments.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
            </select>
            <span className="text-xs text-faint">Each answer uses the latest closed bars.</span>
          </div>
          <div className="max-h-[560px] min-h-[320px] space-y-4 overflow-y-auto p-4">
            {msgs.length === 0 && <p className="py-12 text-center text-[13px] text-faint">Ask about {inst?.label ?? "an instrument"}, or pick a question on the right.</p>}
            {msgs.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="flex justify-end gap-2">
                  <div className="max-w-[80%] rounded-xl rounded-tr-sm bg-accent px-3 py-2 text-[13px] text-white">{m.text}</div>
                  <div className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-navy-700"><User className="h-4 w-4" /></div>
                </div>
              ) : (
                <div key={i} className="flex gap-2">
                  <div className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Bot className="h-4 w-4" /></div>
                  <div className="min-w-0 max-w-[90%] space-y-2">
                    <div className={clsx("rounded-xl rounded-tl-sm border border-line bg-navy-800 px-3 py-2 text-[13px] text-muted", m.meta?.source === "error" && "text-bear")}>
                      <Rich text={m.text} />
                    </div>
                    {m.meta && m.meta.source !== "error" && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <Badge tone={m.meta.source === "ai" ? "accent" : "neutral"}>{m.meta.source === "ai" ? `AI (${m.meta.model})` : "Engine summary"}</Badge>
                        {m.meta.demo && <Badge tone="gold">DEMO DATA</Badge>}
                        <details className="text-faint">
                          <summary className="cursor-pointer">Facts used ({m.meta.cited.length})</summary>
                          <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto">{m.meta.cited.map((f) => <li key={f.id}><span className="num text-faint">[{f.id}]</span> {f.text}</li>)}</ul>
                        </details>
                      </div>
                    )}
                    {m.meta?.warnings.map((w) => <p key={w} className="flex items-start gap-1.5 text-[11px] text-gold"><TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />{w}</p>)}
                    {m.meta?.recommendation && <ModelCard r={m.meta.recommendation} instrument={inst?.label ?? symbol} decimals={inst?.decimals ?? 5} />}
                  </div>
                </div>
              ),
            )}
            {busy && <p className="text-xs text-faint">Analysing…</p>}
            <div ref={end} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void send(q); }} className="flex items-center gap-2 border-t border-line p-3">
            <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={1000} placeholder="Ask about the market…" className="flex-1 rounded-lg border border-line bg-navy-950 px-3 py-2 text-[13px] outline-none placeholder:text-faint focus:border-accent" />
            <button disabled={busy || !q.trim()} className="grid h-9 w-9 place-items-center rounded-lg bg-accent text-white disabled:bg-navy-700 disabled:text-faint" aria-label="Send"><Send className="h-4 w-4" /></button>
          </form>
        </Card>
        <div className="space-y-4">
          <Card title="Try asking">
            <ul className="space-y-1.5">
              {questions.map((x) => (
                <li key={x}><button onClick={() => void send(x)} className="w-full rounded-lg border border-line px-3 py-2 text-left text-[13px] text-muted hover:border-accent/40 hover:text-ink">{x}</button></li>
              ))}
            </ul>
          </Card>
          <Screenshot enabled={live && !!ai?.configured} />
          <Card title="How answers are checked">
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted">
              <li>The AI sees only the engine's fact sheet for this instrument.</li>
              <li>Any price not on that sheet is removed before you see it.</li>
              <li>A trade can only be recommended if the engine confirmed it; the plan comes from the engine, not the AI.</li>
              <li>With no confirmed setup, the answer ends with the NO TRADE line.</li>
              <li>Guarantee language is removed{market === "deriv" ? ", and so are claims that institutions move synthetic prices" : ""}.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
