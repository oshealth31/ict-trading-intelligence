"use client";

import clsx from "clsx";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ImagePlus, Star, Trash2 } from "lucide-react";
import { ALL_MODELS } from "@ict/ict-models";
import { useDataMode } from "@/lib/data-mode";
import { api, type JournalEntry, type JournalResponse, type JournalTrade } from "@/lib/api";
import { Badge, Card, PageHeader } from "@/components/ui";
import { BreakdownTable, StatTiles, Tile, pct, r } from "@/components/stats-ui";

const PERIODS = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];
const input = "w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none focus:border-accent";

function when(t: number, zone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t * 1000));
}

function readFile(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(",")[1] ?? "");
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(f);
  });
}

function Editor({ t, emotions, mistakes, onSaved }: { t: JournalTrade; emotions: string[]; mistakes: string[]; onSaved: (t: JournalTrade) => void }) {
  const [j, setJ] = useState<JournalEntry>(t.journal);
  const [custom, setCustom] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const toggle = (m: string) => setJ({ ...j, mistakes: j.mistakes.includes(m) ? j.mistakes.filter((x) => x !== m) : [...j.mistakes, m] });
  const allMistakes = [...new Set([...mistakes, ...j.mistakes])];

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      onSaved(await api.saveJournal(t.id, j));
      setMsg("Saved.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function upload(f: File | undefined) {
    if (!f) return;
    setMsg(null);
    if (f.size > 2 * 1024 * 1024) return setMsg("Images must be 2 MB or smaller.");
    try {
      await api.addScreenshot(t.id, await readFile(f), f.type);
      onSaved(await api.saveJournal(t.id, {}));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }

  const emotionSelect = (k: "emotionBefore" | "emotionAfter", label: string) => (
    <label className="block">
      <span className="text-[11px] uppercase tracking-wider text-faint">{label}</span>
      <select value={j[k] ?? ""} onChange={(e) => setJ({ ...j, [k]: e.target.value || null })} className={`${input} mt-1`}>
        <option value="">Not recorded</option>
        {[...new Set([...emotions, ...(j[k] ? [j[k]!] : [])])].map((x) => <option key={x}>{x}</option>)}
      </select>
    </label>
  );

  return (
    <div className="grid gap-4 border-t border-line bg-navy-950/40 px-4 py-4 md:grid-cols-2">
      <div className="space-y-3">
        <div>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Did you follow your plan?</div>
          <div className="flex gap-2">
            {([[true, "Yes"], [false, "No"], [null, "Not recorded"]] as const).map(([v, l]) => (
              <button key={l} onClick={() => setJ({ ...j, planFollowed: v })} className={clsx("rounded-md border px-3 py-1 text-[13px]", j.planFollowed === v ? "border-accent text-accent" : "border-line text-muted")}>{l}</button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {emotionSelect("emotionBefore", "Feeling before")}
          {emotionSelect("emotionAfter", "Feeling after")}
        </div>
        <div>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Mistakes</div>
          <div className="flex flex-wrap gap-1.5">
            {allMistakes.map((m) => (
              <button key={m} onClick={() => toggle(m)} className={clsx("rounded border px-2 py-0.5 text-xs", j.mistakes.includes(m) ? "border-bear text-bear" : "border-line text-muted")}>{m}</button>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Add your own" maxLength={60} className={input} />
            <button disabled={!custom.trim()} onClick={() => { setJ({ ...j, mistakes: [...new Set([...j.mistakes, custom.trim()])] }); setCustom(""); }} className="rounded-md border border-line px-3 text-[13px] disabled:opacity-50">Add</button>
          </div>
        </div>
        <div>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Execution rating</div>
          <div className="flex gap-1">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} onClick={() => setJ({ ...j, rating: j.rating === n ? null : n })} aria-label={`${n} of 5`}>
                <Star className={clsx("h-5 w-5", (j.rating ?? 0) >= n ? "fill-gold text-gold" : "text-faint")} />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="space-y-3">
        <label className="block">
          <span className="text-[11px] uppercase tracking-wider text-faint">Notes (setup, reasoning)</span>
          <textarea value={j.notes} onChange={(e) => setJ({ ...j, notes: e.target.value })} rows={3} maxLength={4000} className={`${input} mt-1`} />
        </label>
        <label className="block">
          <span className="text-[11px] uppercase tracking-wider text-faint">Lesson</span>
          <textarea value={j.lessons} onChange={(e) => setJ({ ...j, lessons: e.target.value })} rows={2} maxLength={4000} className={`${input} mt-1`} />
        </label>
        <div>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Screenshots ({t.screenshots.length}/4)</div>
          <div className="flex flex-wrap gap-2">
            {t.screenshots.map((s) => (
              <div key={s.id} className="group relative">
                <a href={`/api/journal/screenshots/${s.id}`} target="_blank" rel="noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/journal/screenshots/${s.id}`} alt={s.caption || "Trade screenshot"} className="h-16 w-24 rounded border border-line object-cover" />
                </a>
                <button onClick={async () => { await api.deleteScreenshot(s.id); onSaved(await api.saveJournal(t.id, {})); }} className="absolute right-1 top-1 rounded bg-navy-950/80 p-0.5 text-faint hover:text-bear" aria-label="Delete screenshot"><Trash2 className="h-3 w-3" /></button>
              </div>
            ))}
            {t.screenshots.length < 4 && (
              <button onClick={() => fileRef.current?.click()} className="grid h-16 w-24 place-items-center rounded border border-dashed border-line text-faint hover:text-accent" aria-label="Add screenshot"><ImagePlus className="h-5 w-5" /></button>
            )}
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={save} disabled={busy} className="rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium text-navy-950 disabled:opacity-60">Save entry</button>
          {msg && <span className="text-xs text-muted">{msg}</span>}
        </div>
      </div>
    </div>
  );
}

export default function JournalPage() {
  const { mode } = useDataMode();
  const live = mode === "live";
  const [days, setDays] = useState(90);
  const [data, setData] = useState<JournalResponse | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const t = Math.floor(Date.now() / 1000);
    try {
      setData(await api.journal(t - days * 86400, t + 86400));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [days]);

  useEffect(() => {
    if (live) void load();
  }, [live, load]);

  if (!live) {
    return (
      <>
        <PageHeader title="Trading journal" subtitle="Your logged trades, with notes, emotions, mistakes and screenshots." />
        <Card><p className="text-[13px] text-muted">Sign in to see your journal. It is built from the trades you log on the Risk Management page.</p></Card>
      </>
    );
  }

  const s = data?.stats;
  const zone = data?.timezone ?? "UTC";
  const modelName = (id: string | null) => (id ? (ALL_MODELS.find((m) => m.id === id)?.name ?? id) : "No model");

  return (
    <>
      <PageHeader
        title="Trading journal"
        subtitle="Results in R (1R = the amount you risked). Review what you did, not only what the market did."
        actions={
          <div className="flex gap-1">
            {PERIODS.map((p) => (
              <button key={p.days} onClick={() => setDays(p.days)} className={clsx("rounded-md border px-2.5 py-1 text-[13px]", days === p.days ? "border-accent text-accent" : "border-line text-muted")}>{p.label}</button>
            ))}
          </div>
        }
      />
      {error && <Card className="mb-4"><p className="text-[13px] text-bear">{error}</p></Card>}
      {s && (
        <div className="space-y-4">
          <StatTiles s={s.overall} />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile label="Open trades" value={String(s.openTrades)} />
            <Tile label="Journaled" value={`${s.journaled} / ${data!.trades.length}`} />
            <Tile label="Plan followed" value={pct(s.planFollowedRate)} />
            <Tile label="Avg win / loss" value={`${r(s.overall.avgWinR)} / ${r(s.overall.avgLossR)}`} />
          </div>

          <Card title={`Trades (${data!.trades.length})`} padded={false}>
            {data!.trades.length === 0 ? (
              <p className="px-4 py-4 text-[13px] text-muted">No trades in this period. Log trades on the <Link href="/risk" className="text-accent hover:underline">Risk Management</Link> page; they appear here to journal.</p>
            ) : (
              <ul>
                {data!.trades.map((t) => {
                  const rr = t.closedAt !== null && t.pnl !== null && t.riskAmount > 0 ? t.pnl / t.riskAmount : null;
                  return (
                    <li key={t.id} className="border-b border-line/60 last:border-0">
                      <button onClick={() => setOpen(open === t.id ? null : t.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left text-[13px]">
                        <span className="num text-muted sm:w-36">{when(t.openedAt, zone)}</span>
                        <span className="font-medium sm:w-20">{t.symbol}</span>
                        <Badge tone={t.direction === "long" ? "bull" : "bear"}>{t.direction === "long" ? "BUY" : "SELL"}</Badge>
                        <span className="hidden min-w-0 flex-1 truncate text-muted sm:inline">{modelName(t.modelId)}</span>
                        <span className="flex-1 sm:hidden" />
                        {t.journal.mistakes.length > 0 && <Badge tone="bear">{t.journal.mistakes.length} mistake{t.journal.mistakes.length > 1 ? "s" : ""}</Badge>}
                        {t.journal.planFollowed === true && <Badge tone="bull">plan</Badge>}
                        <span className={clsx("num w-20 text-right", rr === null ? "text-muted" : rr > 0 ? "text-bull" : rr < 0 ? "text-bear" : "")}>{rr === null ? "open" : r(Math.round(rr * 100) / 100)}</span>
                        <ChevronDown className={clsx("h-4 w-4 text-faint transition", open === t.id && "rotate-180")} />
                      </button>
                      {open === t.id && (
                        <Editor key={t.id} t={t} emotions={data!.emotions} mistakes={data!.mistakes} onSaved={(nt) => { setData((d) => (d ? { ...d, trades: d.trades.map((x) => (x.id === nt.id ? nt : x)) } : d)); void load(); }} />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card title="By model"><BreakdownTable rows={s.byModel} label="Model" /></Card>
            <Card title="By session"><BreakdownTable rows={s.bySession} label="Session" /></Card>
            <Card title="Plan followed vs not"><BreakdownTable rows={s.byPlan} label="Plan" /></Card>
            <Card title="Mistakes"><BreakdownTable rows={s.byMistake} label="Mistake" /></Card>
            <Card title="Feeling before the trade"><BreakdownTable rows={s.byEmotion} label="Feeling" /></Card>
            <Card title={`By weekday (${zone})`}><BreakdownTable rows={s.byWeekday} label="Day" /></Card>
          </div>
          <p className="text-[11px] text-faint">Synthetic-index trades can be logged once their contract specifications are verified (Deriv Stage F). Small samples say little: compare groups only once each has a meaningful number of trades.</p>
        </div>
      )}
    </>
  );
}
