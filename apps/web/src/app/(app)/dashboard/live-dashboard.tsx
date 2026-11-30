"use client";

import clsx from "clsx";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Bell, Pencil, RefreshCw, ShieldCheck, TriangleAlert, Zap } from "lucide-react";
import { familyProfile, formatPrice, type DerivFamily } from "@ict/core";
import type { DiscoveredInstrument } from "@ict/market-data";
import { api, type DashboardResponse, type DashboardWatchlist, type DerivWatchItem, type ForexWatchItem } from "@/lib/api";
import { useMarket } from "@/lib/market-context";
import { SessionsCard } from "@/components/sessions-card";
import { Badge, BiasPill, Card, PageHeader, ProvenanceTag, Stat, StatusBadge } from "@/components/ui";
import { ago, biasLabel, dashboardTone, inMinutes } from "@/lib/dashboard";

const ZONE = "Africa/Gaborone";
const clock = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" }).format(new Date(t * 1000));

function ForexPanel({ d, onOpen }: { d: DashboardResponse; onOpen: (s: string) => void }) {
  const news = d.forex.news;
  const nowS = Math.floor(Date.now() / 1000);
  return (
    <section className="space-y-3 rounded-xl border border-accent/30 bg-accent-soft/20 p-3">
      <header className="flex items-center justify-between px-1">
        <h2 className="text-[13px] font-semibold tracking-wide"><span className="mr-2 inline-block h-2 w-2 rounded-full bg-accent" />Forex</h2>
        <span className="text-[11px] text-faint">ICT models · sessions · news</span>
      </header>
      <p className={clsx("rounded-lg border px-3 py-2 text-[13px]", dashboardTone(d.headline.forex) === "none" ? "border-line text-muted" : "border-bull/30 text-bull")}>{d.headline.forex}</p>

      {news.available && news.activeWindow ? (
        <div className="flex items-start gap-2 rounded-lg border border-bear/30 bg-bear-soft px-3 py-2 text-[13px] text-bear">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>News window now: {news.activeWindow.currency} {news.activeWindow.title} (until {clock(news.activeWindow.to)}). New setups on {news.activeWindow.currency} pairs are blocked by your rules.</span>
        </div>
      ) : news.available && news.nextWindow ? (
        <div className="rounded-lg border border-line px-3 py-2 text-[12px] text-muted">Next news window: {news.nextWindow.currency} {news.nextWindow.title}, from {clock(news.nextWindow.from)} ({inMinutes(news.nextWindow.from - nowS)}).</div>
      ) : !news.available ? (
        <div className="rounded-lg border border-line px-3 py-2 text-[12px] text-muted">Economic calendar unavailable{news.error ? `: ${news.error}` : ""}. Check releases yourself before acting.</div>
      ) : null}

      <ul className="space-y-2">
        {d.forex.items.map((f) => <ForexRow key={f.symbol} f={f} onOpen={onOpen} />)}
        {d.forex.items.length === 0 && <li className="px-1 text-[13px] text-muted">No Forex pairs on your dashboard.</li>}
      </ul>

      {!!news.highImpactNext24h?.length && (
        <Card title="High-impact news, next 24 h" action={<Link href="/calendar" className="text-xs text-accent">Calendar →</Link>} padded={false}>
          <ul className="divide-y divide-line">
            {news.highImpactNext24h.map((e) => (
              <li key={e.id} className="flex items-center gap-2 px-4 py-2 text-[13px]">
                <Badge tone="bear">High</Badge>
                <span className="w-9 font-medium">{e.currency}</span>
                <span className="flex-1 truncate">{e.title}</span>
                <span className="num text-xs text-muted">{e.timeKnown ? clock(e.time) : "time not fixed"}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <SessionsCard />
    </section>
  );
}

function ForexRow({ f, onOpen }: { f: ForexWatchItem; onOpen: (s: string) => void }) {
  const name = f.symbol.replace(/^frx(\w{3})(\w{3})$/, "$1/$2");
  return (
    <li className="rounded-lg border border-line bg-navy-900/80 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <button onClick={() => onOpen(f.symbol)} className="font-medium hover:text-accent">{name}</button>
        {f.htfBias && <BiasPill bias={biasLabel(f.htfBias)} />}
        {f.stale && <Badge tone="bear">Stale</Badge>}
        {f.missing.length > 0 && <span title="These timeframes could not be loaded, so the bias uses fewer timeframes than usual."><Badge tone="bear">Missing {f.missing.join("/")}</Badge></span>}
        <span className="num ml-auto text-[13px]">{f.price !== null ? formatPrice(f.price, f.decimals ?? 5) : "—"}</span>
      </div>
      {f.error ? (
        <p className="mt-1.5 text-[12px] text-bear">{f.error}</p>
      ) : f.highlights.length ? (
        <ul className="mt-1.5 space-y-1">
          {f.highlights.slice(0, 3).map((h) => (
            <li key={h.modelId} className="flex items-center gap-2 text-[12px]">
              <StatusBadge status={h.status} />
              <span className="flex-1 truncate text-muted">{h.modelName}</span>
              {h.direction && <span className={h.direction === "BUY" ? "text-bull" : "text-bear"}>{h.direction}</span>}
              {h.rr !== null && <span className="num text-faint">{h.rr.toFixed(1)}R</span>}
              {h.blocked && <Badge tone="bear">Blocked</Badge>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1.5 text-[12px] text-faint">No setup developing. {f.counts.blocked ? `${f.counts.blocked} blocked by your risk rules.` : ""}</p>
      )}
    </li>
  );
}

function DerivPanel({ d, onOpen }: { d: DashboardResponse; onOpen: (s: string) => void }) {
  return (
    <section className="space-y-3 rounded-xl border border-gold/30 bg-gold-soft/20 p-3">
      <header className="flex items-center justify-between px-1">
        <h2 className="text-[13px] font-semibold tracking-wide"><span className="mr-2 inline-block h-2 w-2 rounded-full bg-gold" />Deriv synthetics</h2>
        <span className="text-[11px] text-faint">{d.deriv.catalogue.total} indices on the feed{d.deriv.catalogue.suspended ? ` · ${d.deriv.catalogue.suspended} suspended` : ""}</span>
      </header>
      <p className={clsx("rounded-lg border px-3 py-2 text-[13px]", dashboardTone(d.headline.deriv) === "recommended" ? "border-bull/30 text-bull" : dashboardTone(d.headline.deriv) === "none" ? "border-line text-muted" : "border-gold/30 text-gold")}>{d.headline.deriv}</p>
      <ul className="space-y-2">
        {d.deriv.items.map((x) => <DerivRow key={x.symbol} x={x} onOpen={onOpen} />)}
        {d.deriv.items.length === 0 && <li className="px-1 text-[13px] text-muted">No synthetic indices on your dashboard.</li>}
      </ul>
      <div className="rounded-lg border border-line px-3 py-2 text-[12px] text-muted">
        <div className="mb-1 flex items-center gap-1.5 text-ink"><ShieldCheck className="h-3.5 w-3.5 text-gold" />Validated strategy–index pairs: {d.deriv.validatedPairs.length}</div>
        <ul className="list-disc space-y-0.5 pl-4">{d.deriv.rules.map((r) => <li key={r}>{r}</li>)}</ul>
      </div>
    </section>
  );
}

function DerivRow({ x, onOpen }: { x: DerivWatchItem; onOpen: (s: string) => void }) {
  const family = x.family ? familyProfile(x.family as DerivFamily).label : null;
  const shown = x.strategies.filter((s) => s.status !== "No trade");
  return (
    <li className="rounded-lg border border-line bg-navy-900/80 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => onOpen(x.symbol)} className="font-medium hover:text-gold">{x.name ?? x.symbol}</button>
        {family && <Badge>{family}</Badge>}
        {x.openNow === false && <Badge tone="bear">Closed</Badge>}
        {x.stale && <Badge tone="bear">Stale</Badge>}
        {x.missing.length > 0 && <span title="These timeframes could not be loaded, so the bias uses fewer timeframes than usual."><Badge tone="bear">Missing {x.missing.join("/")}</Badge></span>}
        <span className="num ml-auto text-[13px]">{x.price !== null ? formatPrice(x.price, x.decimals ?? 2) : "—"}</span>
      </div>
      {x.error ? (
        <p className="mt-1.5 text-[12px] text-bear">{x.error}</p>
      ) : (
        <>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-muted">
            {x.htfBias && <span>Bias {x.htfBias}</span>}
            <span>· {x.counts.confirmed} confirmed</span>
            <span>· {x.counts.monitoring} monitoring</span>
            <span>· {x.counts.validatedStrategies} validated here</span>
          </div>
          {shown.length ? (
            <ul className="mt-1.5 space-y-1">
              {shown.slice(0, 3).map((s) => (
                <li key={s.modelId} className="flex items-center gap-2 text-[12px]" title={s.reason}>
                  <StatusBadge status={s.status} />
                  <span className="flex-1 truncate text-muted">{s.modelName}</span>
                  {s.recommended ? (
                    <><Badge tone="bull">Recommended</Badge>{s.direction && <span className={s.direction === "BUY" ? "text-bull" : "text-bear"}>{s.direction}</span>}</>
                  ) : (
                    <Badge>{s.role === "evaluate-only" ? "Evaluate only" : "Study only"}</Badge>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1.5 text-[12px] text-faint">No strategy monitoring or confirmed.</p>
          )}
          {x.spikes && (
            <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-faint" title={x.spikes.note}>
              <Zap className="h-3 w-3 text-gold" />
              {x.spikes.lastAt ? `Last sudden move ${x.spikes.direction} ${ago(Math.floor(Date.now() / 1000) - x.spikes.lastAt)} · ${x.spikes.count} in the last ${x.spikes.windowBars} min. Recorded, not predicted.` : `No sudden move in the last ${x.spikes.windowBars} min.`}
            </p>
          )}
        </>
      )}
    </li>
  );
}

function WatchlistEditor({ current, onSaved, onClose }: { current: DashboardWatchlist; onSaved: () => void; onClose: () => void }) {
  const [lists, setLists] = useState<{ forex: DiscoveredInstrument[]; deriv: DiscoveredInstrument[] } | null>(null);
  const [pick, setPick] = useState<DashboardWatchlist>(current);
  const [max, setMax] = useState(6);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([api.instruments("forex"), api.instruments("deriv"), api.dashboardWatchlist()])
      .then(([f, z, w]) => (setLists({ forex: f.instruments, deriv: z.instruments }), setMax(w.max)))
      .catch((e: Error) => setError(e.message));
  }, []);

  const toggle = (market: "forex" | "deriv", s: string) =>
    setPick((p) => {
      const has = p[market].includes(s);
      if (!has && p[market].length >= max) {
        setError(`At most ${max} per market: each one loads every timeframe on a free server.`);
        return p;
      }
      setError(null);
      return { ...p, [market]: has ? p[market].filter((x) => x !== s) : [...p[market], s] };
    });

  const save = async () => {
    setSaving(true);
    try {
      await api.saveDashboardWatchlist(pick);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Dashboard watchlist" action={<button onClick={onClose} className="text-xs text-muted hover:text-ink">Close</button>}>
      {!lists ? (
        <p className="text-[13px] text-muted">{error ?? "Loading instruments…"}</p>
      ) : (
        <>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter instruments" className="mb-3 w-full rounded-lg border border-line bg-navy-950 px-2.5 py-1.5 text-[13px] outline-none placeholder:text-faint" />
          <div className="grid gap-4 md:grid-cols-2">
            {(["forex", "deriv"] as const).map((m) => (
              <div key={m}>
                <div className="mb-1.5 text-[11px] uppercase tracking-wider text-faint">{m === "forex" ? "Forex pairs" : "Synthetic indices"} · {pick[m].length}/{max}</div>
                <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                  {lists[m].filter((i) => `${i.name} ${i.apiSymbol}`.toLowerCase().includes(query.toLowerCase())).map((i) => (
                    <li key={i.apiSymbol}>
                      <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[13px] hover:bg-navy-800">
                        <input type="checkbox" checked={pick[m].includes(i.apiSymbol)} onChange={() => toggle(m, i.apiSymbol)} />
                        <span className="flex-1 truncate">{i.name}</span>
                        <span className="text-[11px] text-faint">{i.apiSymbol}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {error && <p className="mt-2 text-[12px] text-bear">{error}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted">Cancel</button>
            <button onClick={save} disabled={saving} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{saving ? "Saving…" : "Save"}</button>
          </div>
        </>
      )}
    </Card>
  );
}

export function LiveDashboard() {
  const { market, setMarket } = useMarket();
  const [d, setD] = useState<DashboardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      setD(await api.dashboard(refresh));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 120_000);
    return () => clearInterval(t);
  }, [load]);

  const open = (m: "forex" | "deriv") => (symbol: string) => {
    setMarket(m);
    window.location.assign(`/signals?symbol=${encodeURIComponent(symbol)}`);
  };

  const r = d?.risk;
  const panels = d ? [<ForexPanel key="f" d={d} onOpen={open("forex")} />, <DerivPanel key="d" d={d} onOpen={open("deriv")} />] : [];
  if (market === "deriv") panels.reverse();

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle="Forex and Deriv synthetics side by side, each analysed by its own rules. Analysis only: nothing here places a trade."
        actions={
          <div className="flex items-center gap-2">
            <ProvenanceTag p="live" />
            <button onClick={() => setEditing((v) => !v)} className="flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted hover:text-ink"><Pencil className="h-3.5 w-3.5" />Watchlist</button>
            <button onClick={() => void load(true)} disabled={loading} className="flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted hover:text-ink disabled:opacity-50"><RefreshCw className={clsx("h-3.5 w-3.5", loading && "animate-spin")} />Refresh</button>
          </div>
        }
      />

      {editing && d && (
        <div className="mb-4">
          <WatchlistEditor current={d.watchlist} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), void load(true))} />
        </div>
      )}

      {error && <div className="mb-4 rounded-lg border border-bear/30 bg-bear-soft px-3 py-2 text-[13px] text-bear">{error}</div>}
      {!d && !error && <p className="text-[13px] text-muted">Analysing your watchlist on every timeframe. The first load can take up to a minute on the free server…</p>}

      {d && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Today's P&L" value={r ? `${r.summary.todayPnl < 0 ? "−" : "+"}${Math.abs(r.summary.todayPnl).toFixed(2)} ${r.currency}` : "—"} tone={r ? (r.summary.todayPnl < 0 ? "bear" : r.summary.todayPnl > 0 ? "bull" : undefined) : undefined} hint={r ? `${r.summary.tradesToday}${r.maxTradesPerDay ? ` of ${r.maxTradesPerDay}` : ""} trades today` : "Risk profile unavailable"} />
            <Stat label="Daily loss room" value={r ? `${r.summary.dailyRoom.toFixed(2)} ${r.currency}` : "—"} hint={r ? `Limit ${r.summary.dailyLossLimit.toFixed(2)} · open risk ${r.summary.openRisk.toFixed(2)}` : undefined} tone={r && r.summary.dailyRoom <= 0 ? "bear" : undefined} />
            <Stat label="Open trades" value={r ? r.open.forex + r.open.deriv : "—"} hint={r ? `${r.open.forex} Forex · ${r.open.deriv} synthetic (logged by you)` : undefined} />
            <Stat label="Unread alerts" value={d.alerts.unread} tone={d.alerts.unread ? "gold" : undefined} hint={`Feed: ${d.system.feed.state}${d.system.ticks.staleOver60s ? ` · ${d.system.ticks.staleOver60s} quiet tick streams` : ""}`} />
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-2">{panels}</div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card title="Recent backtests" action={<Link href="/backtesting" className="text-xs text-accent">Backtesting →</Link>} padded={false}>
              {d.backtests.length ? (
                <ul className="divide-y divide-line">
                  {d.backtests.map((b) => (
                    <li key={b.id} className="flex items-center gap-2 px-4 py-2 text-[13px]">
                      <span className="w-24 truncate font-medium">{b.symbol}</span>
                      <Badge tone={b.market === "forex" ? "accent" : "gold"}>{b.execution === "ticks" ? "ticks" : "bars"}</Badge>
                      <span className="flex-1 text-muted">{b.status === "done" ? `${b.trades ?? 0} trades${b.expectancyR !== null ? ` · ${b.expectancyR >= 0 ? "+" : ""}${b.expectancyR.toFixed(2)}R avg` : ""}` : b.status}</span>
                      <span className="text-[11px] text-faint">{ago(Math.floor(Date.now() / 1000) - b.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="p-4 text-[13px] text-muted">No backtests yet.</p>
              )}
            </Card>
            <Card title={<span className="flex items-center gap-1.5"><Bell className="h-4 w-4" />Latest alerts</span>} padded={false}>
              {d.alerts.latest.length ? (
                <ul className="divide-y divide-line">
                  {d.alerts.latest.map((a) => (
                    <li key={a.id} className={clsx("flex items-center gap-2 px-4 py-2 text-[13px]", a.read && "text-muted")}>
                      <span className="flex-1 truncate">{a.title}</span>
                      <span className="text-[11px] text-faint">{ago(Math.floor(Date.now() / 1000) - a.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="p-4 text-[13px] text-muted">No alerts yet. Set them up in Settings.</p>
              )}
            </Card>
          </div>

          <p className="mt-4 text-center text-[11px] text-faint">
            {d.notice} Updated {new Date(d.generatedAt).toLocaleTimeString("en-GB", { timeZone: ZONE })}{d.cached ? " (cached)" : ""}; refreshes every 2 minutes.
          </p>
        </>
      )}
    </>
  );
}
