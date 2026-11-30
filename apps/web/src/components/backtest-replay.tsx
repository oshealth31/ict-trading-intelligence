"use client";

import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronsLeft, ChevronsRight, MousePointer2, Pause, Play, Square, StepBack, StepForward, StickyNote, Minus, TrendingUp, Trash2, Undo2 } from "lucide-react";
import type { SimTrade } from "@ict/backtest";
import { api, type BacktestRun } from "@/lib/api";
import { aggregate, DRAWING_COLORS, newId, TOOL_LABEL, type Drawing, type DrawingType, type OhlcBar } from "@/lib/drawings";
import { ReplayChart, type ReplayLine, type ReplayMarker } from "./replay-chart";
import { Card } from "./ui";
import { r as fmtR } from "./stats-ui";

const SPEEDS = [1, 2, 5, 10, 20, 50];
const VIEWS = [
  { id: "5M", seconds: 300 },
  { id: "15M", seconds: 900 },
  { id: "1H", seconds: 3600 },
] as const;
const BASE = 300;
const SHORT: Record<string, string> = {
  "silver-bullet": "SB",
  "ict-2022": "2022",
  "judas-swing": "Judas",
  unicorn: "Unicorn",
  ote: "OTE",
  "power-of-three": "AMD",
  "sweep-mss": "Sweep+MSS",
};

const TOOLS: Array<{ id: DrawingType | null; icon: typeof Minus; label: string }> = [
  { id: null, icon: MousePointer2, label: "Move (no drawing)" },
  { id: "hline", icon: Minus, label: TOOL_LABEL.hline },
  { id: "trend", icon: TrendingUp, label: TOOL_LABEL.trend },
  { id: "rect", icon: Square, label: TOOL_LABEL.rect },
  { id: "note", icon: StickyNote, label: TOOL_LABEL.note },
];

function barOpen(closeTime: number, tf: number) {
  const open = closeTime - BASE;
  return open - (open % tf);
}

export function BacktestReplay({ run, zone }: { run: BacktestRun; zone: string }) {
  const [raw, setRaw] = useState<OhlcBar[] | null>(null);
  const [decimals, setDecimals] = useState(5);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(5);
  const [view, setView] = useState<(typeof VIEWS)[number]["id"]>("5M");
  const [follow, setFollow] = useState(true);
  const [tool, setTool] = useState<DrawingType | null>(null);
  const [color, setColor] = useState<string>(DRAWING_COLORS[0]);
  const [noteText, setNoteText] = useState("");
  const [drawings, setDrawings] = useState<Drawing[]>((run.drawings as Drawing[]) ?? []);
  const [pending, setPending] = useState<{ t: number; p: number } | null>(null);
  const [hover, setHover] = useState<{ t: number; p: number } | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error" | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const skipSave = useRef(true);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  // Load the exact bars this run was tested on.
  useEffect(() => {
    setRaw(null);
    setError(null);
    setPlaying(false);
    skipSave.current = true;
    setDrawings((run.drawings as Drawing[]) ?? []);
    api
      .backtestBars(run.id)
      .then((r) => {
        const bars = r.bars.map(([time, open, high, low, close]) => ({ time: time!, open: open!, high: high!, low: low!, close: close! }));
        if (!bars.length) throw new Error("This run has no stored bars. Runs made before the replay feature need to be run again.");
        setRaw(bars);
        if (r.decimals !== null) setDecimals(r.decimals);
        const start = bars.findIndex((b) => b.time + BASE >= (run.periodFrom ?? 0));
        setCursor(Math.max(Math.min(100, bars.length), start));
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [run.id, run.drawings, run.periodFrom]);

  // Save drawings shortly after each change.
  useEffect(() => {
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    setSaveState("saving");
    const t = setTimeout(() => {
      api.saveDrawings(run.id, drawings).then(() => setSaveState("saved")).catch(() => setSaveState("error"));
    }, 600);
    return () => clearTimeout(t);
  }, [drawings, run.id]);

  const total = raw?.length ?? 0;
  const atEnd = cursor >= total;

  // Playback: up to 20 frames a second; faster speeds reveal several bars per frame.
  useEffect(() => {
    if (!playing || !raw) return;
    const perFrame = Math.max(1, Math.round(speed / 20));
    const interval = Math.max(50, 1000 / speed);
    const t = setInterval(() => {
      setCursor((c) => {
        const n = Math.min(raw.length, c + perFrame);
        if (n >= raw.length) setPlaying(false);
        return n;
      });
    }, interval);
    return () => clearInterval(t);
  }, [playing, speed, raw]);

  const step = useCallback((n: number) => setCursor((c) => Math.max(1, Math.min(total, c + n))), [total]);

  const trades = useMemo(() => (run.trades ?? []) as SimTrade[], [run.trades]);
  const now = raw && cursor > 0 ? raw[cursor - 1]!.time + BASE : 0;

  const jumpToNextTrade = () => {
    if (!raw) return;
    const next = trades.find((t) => t.decidedAt > now);
    if (!next) return;
    const idx = raw.findIndex((b) => b.time + BASE >= next.decidedAt);
    if (idx >= 0) setCursor(idx + 1);
  };

  // Keyboard: space play/pause, arrows step (ignored while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === "ArrowRight") step(1);
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "Escape") {
        setPending(null);
        setTool(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  const tf = VIEWS.find((v) => v.id === view)!.seconds;
  const shown = useMemo(() => (raw ? (tf === BASE ? raw.slice(0, cursor) : aggregate(raw.slice(0, cursor), tf)) : []), [raw, cursor, tf]);

  const { markers, lines, closed } = useMemo(() => {
    const markers: ReplayMarker[] = [];
    const lines: ReplayLine[] = [];
    const closed: SimTrade[] = [];
    for (const t of trades) {
      if (t.decidedAt > now) continue;
      const bull = t.direction === "bullish";
      markers.push({ time: barOpen(t.decidedAt, tf), position: bull ? "belowBar" : "aboveBar", shape: bull ? "arrowUp" : "arrowDown", color: bull ? "#34b67a" : "#e2555a", text: `${SHORT[t.modelId] ?? t.modelId} ${bull ? "BUY" : "SELL"}` });
      const done = t.exitAt !== null && t.exitAt <= now && t.outcome !== "open";
      if (done) {
        const filled = t.r !== null;
        if (filled) closed.push(t);
        markers.push({ time: barOpen(t.exitAt!, tf), position: "inBar", shape: "circle", color: !filled ? "#94a0b8" : (t.r ?? 0) > 0 ? "#34b67a" : "#e2555a", text: filled ? fmtR(t.r) : t.outcome });
      } else {
        const name = SHORT[t.modelId] ?? t.modelId;
        const filledYet = t.filledAt !== null && t.filledAt <= now - BASE;
        lines.push({ key: `${t.id}e`, price: t.entry, color: "#4d8dff", title: `${name} ${filledYet ? "entry" : "limit"}` });
        lines.push({ key: `${t.id}s`, price: t.stop, color: "#e2555a", title: "stop" });
        lines.push({ key: `${t.id}t`, price: t.target, color: "#34b67a", title: "TP1" });
      }
    }
    return { markers, lines, closed };
  }, [trades, now, tf]);

  const totalR = closed.reduce((s, t) => s + (t.r ?? 0), 0);
  const wins = closed.filter((t) => (t.r ?? 0) > 0).length;

  const onPick = (t: number, p: number) => {
    if (!tool) return;
    if (tool === "hline") setDrawings((d) => [...d, { id: newId(), type: "hline", color, t1: t, p1: p }]);
    else if (tool === "note") {
      const text = noteText.trim();
      if (!text) return;
      setDrawings((d) => [...d, { id: newId(), type: "note", color, t1: t, p1: p, text }]);
    } else if (!pending) setPending({ t, p });
    else if (pending.t === t && Math.abs(pending.p - p) < 1e-12) return; // same spot twice: wait for a real second point
    else {
      setDrawings((d) => [...d, { id: newId(), type: tool, color, t1: pending.t, p1: pending.p, t2: t, p2: p }]);
      setPending(null);
    }
  };

  const preview: Drawing | null = useMemo(() => {
    if (!tool || !hover) return null;
    if (tool === "hline") return { id: "preview", type: "hline", color, t1: hover.t, p1: hover.p };
    if ((tool === "trend" || tool === "rect") && pending) return { id: "preview", type: tool, color, t1: pending.t, p1: pending.p, t2: hover.t, p2: hover.p };
    return null;
  }, [tool, hover, pending, color]);

  if (error) return <Card title="Replay"><p className="text-[13px] text-muted">{error}</p></Card>;
  if (!raw) return <Card title="Replay"><p className="text-[13px] text-muted">Loading bars…</p></Card>;

  const fmtTime = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t * 1000));
  const btn = "grid h-8 w-8 place-items-center rounded-md border border-line text-muted hover:text-ink disabled:opacity-40";

  return (
    <Card title="Replay" action={<span className="text-xs text-muted">{fmtTime(now)} · bar {cursor.toLocaleString()} / {total.toLocaleString()}</span>} padded={false}>
      {/* Player */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <button className={btn} onClick={() => setCursor(Math.min(100, total))} aria-label="Back to start"><ChevronsLeft className="h-4 w-4" /></button>
        <button className={btn} onClick={() => step(-1)} aria-label="One bar back"><StepBack className="h-4 w-4" /></button>
        <button onClick={() => (atEnd ? (setCursor(Math.min(100, total)), setPlaying(true)) : setPlaying(!playing))} className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-navy-950" aria-label={playing ? "Pause" : "Play"}>
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />} {playing ? "Pause" : atEnd ? "Replay" : "Play"}
        </button>
        <button className={btn} onClick={() => step(1)} disabled={atEnd} aria-label="One bar forward"><StepForward className="h-4 w-4" /></button>
        <button className={btn} onClick={jumpToNextTrade} disabled={!trades.some((t) => t.decidedAt > now)} aria-label="Jump to the next trade"><ChevronsRight className="h-4 w-4" /></button>
        <label className="ml-1 flex items-center gap-1.5 text-xs text-muted">
          Speed
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="rounded-md border border-line bg-navy-950 px-1.5 py-1 text-[13px] text-ink">
            {SPEEDS.map((s) => <option key={s} value={s}>{s} bar{s > 1 ? "s" : ""}/s</option>)}
          </select>
        </label>
        <div className="flex overflow-hidden rounded-md border border-line text-xs">
          {VIEWS.map((v) => (
            <button key={v.id} onClick={() => setView(v.id)} className={clsx("px-2 py-1.5", view === v.id ? "bg-accent/15 text-accent" : "text-muted")}>{v.id}</button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />Follow</label>
        <span className="ml-auto text-xs text-muted">
          Closed <span className="num text-ink">{closed.length}</span> · won <span className="num text-ink">{wins}</span> · <span className={clsx("num", totalR > 0 ? "text-bull" : totalR < 0 ? "text-bear" : "text-ink")}>{fmtR(Math.round(totalR * 100) / 100)}</span>
        </span>
      </div>
      <input type="range" min={1} max={total} value={cursor} onChange={(e) => setCursor(Number(e.target.value))} className="w-full accent-[#4d8dff]" aria-label="Replay position" />

      {/* Drawing tools */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
        {TOOLS.map((t) => (
          <button key={t.label} onClick={() => { setTool(t.id); setPending(null); }} className={clsx("grid h-8 w-8 place-items-center rounded-md border", tool === t.id ? "border-accent bg-accent/15 text-accent" : "border-line text-muted hover:text-ink")} title={t.label} aria-label={t.label} aria-pressed={tool === t.id}>
            <t.icon className="h-4 w-4" />
          </button>
        ))}
        <span className="mx-1 h-5 w-px bg-line" />
        {DRAWING_COLORS.map((c) => (
          <button key={c} onClick={() => setColor(c)} className={clsx("h-5 w-5 rounded-full border-2", color === c ? "border-ink" : "border-transparent")} style={{ background: c }} aria-label={`Colour ${c}`} />
        ))}
        {tool === "note" && <input value={noteText} onChange={(e) => setNoteText(e.target.value)} maxLength={80} placeholder="Note text, then click the chart" className="ml-1 w-56 rounded-md border border-line bg-navy-950 px-2 py-1 text-[13px] outline-none focus:border-accent" />}
        <span className="ml-auto flex items-center gap-2 text-xs text-muted">
          {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "error" ? <span className="text-bear">Not saved</span> : null}
          <button onClick={() => setDrawings((d) => d.slice(0, -1))} disabled={!drawings.length} className={btn} aria-label="Undo last drawing"><Undo2 className="h-4 w-4" /></button>
          <button
            onClick={() => (confirmClear ? (setDrawings([]), setConfirmClear(false)) : (setConfirmClear(true), setTimeout(() => setConfirmClear(false), 3000)))}
            disabled={!drawings.length}
            className={clsx("flex h-8 items-center gap-1 rounded-md border px-2 disabled:opacity-40", confirmClear ? "border-bear text-bear" : "border-line text-muted")}
          >
            <Trash2 className="h-3.5 w-3.5" /> {confirmClear ? "Click again to clear" : "Clear"}
          </button>
        </span>
      </div>
      {tool && (
        <div className="border-b border-line bg-navy-950/40 px-3 py-1.5 text-xs text-muted">
          {tool === "hline" ? "Click the chart to place a horizontal line." : tool === "note" ? "Type the note, then click where it belongs." : pending ? "Click the second point. Esc cancels." : `Click the first point of the ${TOOL_LABEL[tool].toLowerCase()}.`}
        </div>
      )}

      <ReplayChart
        bars={shown}
        tfSeconds={tf}
        decimals={decimals}
        markers={markers}
        lines={lines}
        drawings={drawings}
        preview={preview}
        follow={follow && !tool}
        height={narrow ? 340 : 480}
        drawingMode={tool !== null}
        onPick={onPick}
        onHover={(t, p) => setHover({ t, p })}
      />

      {drawings.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 border-t border-line px-3 py-2">
          {drawings.map((d) => (
            <li key={d.id} className="flex items-center gap-1.5 rounded border border-line px-2 py-0.5 text-xs">
              <span className="h-2 w-2 rounded-full" style={{ background: d.color }} />
              {d.type === "note" ? `“${d.text}”` : d.type === "hline" ? `Line ${d.p1.toFixed(decimals)}` : TOOL_LABEL[d.type]}
              <button onClick={() => setDrawings((xs) => xs.filter((x) => x.id !== d.id))} className="text-faint hover:text-bear" aria-label="Delete drawing">×</button>
            </li>
          ))}
        </ul>
      )}
      <p className="border-t border-line px-3 py-2 text-[11px] text-faint">
        Replays the bars and trades of this backtest. Arrows mark when a model confirmed a setup; circles mark the exit. Shortcuts: space play/pause, ← → one bar, Esc stop drawing. Drawings are saved with this run.
      </p>
    </Card>
  );
}
