"use client";

import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import type { DiscoveredInstrument } from "@ict/market-data";
import { api, type AlertSettings, type AlertSettingsResponse } from "@/lib/api";
import { useDataMode } from "@/lib/data-mode";
import { Badge, Card } from "./ui";

const input = "rounded border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none focus:border-accent";

export function AlertSettingsCard() {
  const { mode } = useDataMode();
  const [meta, setMeta] = useState<AlertSettingsResponse | null>(null);
  const [s, setS] = useState<AlertSettings | null>(null);
  const [instruments, setInstruments] = useState<DiscoveredInstrument[]>([]);
  const [pick, setPick] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api.alertSettings();
    setMeta(r);
    setS(r.settings);
  }, []);

  useEffect(() => {
    if (mode !== "live") return;
    void load().catch((e) => setMsg(e instanceof Error ? e.message : String(e)));
    void Promise.all([api.instruments("forex"), api.instruments("deriv")])
      .then(([f, d]) => setInstruments([...f.instruments, ...d.instruments]))
      .catch(() => undefined);
  }, [mode, load]);

  if (mode !== "live") {
    return (
      <Card title="Alerts" className="lg:col-span-2">
        <p className="text-[13px] text-muted">Sign in to set up alerts. They run on the server against live data and appear under the bell icon.</p>
      </Card>
    );
  }
  if (!s || !meta) return <Card title="Alerts" className="lg:col-span-2"><p className="text-[13px] text-muted">{msg ?? "Loading…"}</p></Card>;

  const nameOf = (sym: string) => instruments.find((i) => i.apiSymbol === sym)?.forexSymbol ?? instruments.find((i) => i.apiSymbol === sym)?.name ?? sym;
  const toggleModel = (id: string) => setS({ ...s, models: s.models.includes(id) ? s.models.filter((m) => m !== id) : [...s.models, id] });

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      setS(await api.saveAlertSettings(s!));
      setMsg("Saved.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runNow() {
    setBusy(true);
    try {
      const r = await api.runAlerts();
      setMsg(`Checked ${r.checked.length ? r.checked.map(nameOf).join(", ") : "nothing"}; ${r.created} new alert${r.created === 1 ? "" : "s"}.${r.skipped.length ? ` Skipped: ${r.skipped.map((x) => `${nameOf(x.symbol)} (${x.reason})`).join("; ")}` : ""}`);
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const last = meta.watcher.lastRun;
  return (
    <div id="alerts" className="lg:col-span-2 scroll-mt-20">
      <Card title="Alerts" action={<Badge tone={s.enabled ? "bull" : "neutral"}>{s.enabled ? "On" : "Off"}</Badge>}>
        <div className="grid gap-6 md:grid-cols-2">
          <div className="space-y-4">
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
              Watch my instruments and alert me
            </label>

            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Watchlist (up to 5)</div>
              <div className="mb-2 flex flex-wrap gap-1.5">
                {s.watchlist.map((w) => (
                  <span key={w} className="inline-flex items-center gap-1 rounded border border-line px-2 py-0.5 text-xs">
                    {nameOf(w)}
                    <button onClick={() => setS({ ...s, watchlist: s.watchlist.filter((x) => x !== w) })} aria-label={`Remove ${w}`}><X className="h-3 w-3" /></button>
                  </span>
                ))}
                {!s.watchlist.length && <span className="text-xs text-muted">Empty</span>}
              </div>
              <div className="flex gap-2">
                <select value={pick} onChange={(e) => setPick(e.target.value)} className={`${input} min-w-0 flex-1`}>
                  <option value="">Add an instrument…</option>
                  {instruments.filter((i) => !s.watchlist.includes(i.apiSymbol)).map((i) => <option key={i.apiSymbol} value={i.apiSymbol}>{i.forexSymbol ?? i.name} ({i.market === "forex" ? "Forex" : "Deriv"})</option>)}
                </select>
                <button disabled={!pick || s.watchlist.length >= 5} onClick={() => { setS({ ...s, watchlist: [...s.watchlist, pick] }); setPick(""); }} className="rounded-md border border-line px-3 text-[13px] disabled:opacity-50">Add</button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-[13px]">
              <label className="space-y-1"><span className="block text-[11px] uppercase tracking-wider text-faint">Structure timeframe</span>
                <select value={s.timeframe} onChange={(e) => setS({ ...s, timeframe: e.target.value as AlertSettings["timeframe"] })} className={`${input} w-full`}>{["5M", "15M", "1H"].map((t) => <option key={t}>{t}</option>)}</select>
              </label>
              <label className="space-y-1"><span className="block text-[11px] uppercase tracking-wider text-faint">&quot;Approaching&quot; within</span>
                <div className="flex items-center gap-1"><input type="number" step={0.1} min={0.1} max={3} value={s.approachAtr} onChange={(e) => setS({ ...s, approachAtr: Number(e.target.value) })} className={`${input} num w-20`} /> ATR</div>
              </label>
              <label className="space-y-1"><span className="block text-[11px] uppercase tracking-wider text-faint">News warning</span>
                <div className="flex items-center gap-1"><input type="number" min={5} max={240} value={s.newsLeadMinutes} onChange={(e) => setS({ ...s, newsLeadMinutes: Number(e.target.value) })} className={`${input} num w-20`} /> min before</div>
              </label>
              <label className="space-y-1"><span className="block text-[11px] uppercase tracking-wider text-faint">News impact</span>
                <select value={s.newsMinImpact} onChange={(e) => setS({ ...s, newsMinImpact: e.target.value as "high" | "medium" })} className={`${input} w-full`}><option value="high">High only</option><option value="medium">Medium and high</option></select>
              </label>
            </div>

            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Deliver to</div>
              <ul className="space-y-1.5 text-[13px]">
                {meta.channels.map((c) => (
                  <li key={c.id}>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" disabled={c.id === "in-app" || !c.configured} checked={c.id === "in-app" || s.channels.includes(c.id)} onChange={(e) => setS({ ...s, channels: e.target.checked ? [...s.channels, c.id] : s.channels.filter((x) => x !== c.id) })} />
                      {c.name} {!c.configured && <Badge>not set up</Badge>}
                    </label>
                    {c.hint && <div className="ml-6 text-[11px] text-faint">{c.hint}</div>}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Alert me about</div>
              <ul className="space-y-1.5 text-[13px]">
                {meta.kinds.map((k) => (
                  <li key={k.id}><label className="flex items-center gap-2"><input type="checkbox" checked={!!s.kinds[k.id]} onChange={(e) => setS({ ...s, kinds: { ...s.kinds, [k.id]: e.target.checked } })} />{k.label}</label></li>
                ))}
              </ul>
            </div>
            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Setups from these models {s.models.length === 0 && "(all)"}</div>
              <div className="flex flex-wrap gap-1.5">
                {meta.models.map((m) => (
                  <button key={m.id} onClick={() => toggleModel(m.id)} className={`rounded border px-2 py-0.5 text-xs ${s.models.includes(m.id) ? "border-accent text-accent" : "border-line text-muted"}`}>{m.name}</button>
                ))}
              </div>
            </div>
            <div className="rounded-md border border-line p-3 text-xs text-muted">
              <div>Watcher: {meta.watcher.running ? `checks every ${Math.round(meta.watcher.intervalMs / 60000)} min` : "not running on this server"}.</div>
              <div>{last ? `Last check ${new Date(last.at * 1000).toLocaleTimeString()}: ${last.checked.length} instrument(s), ${last.created} new alert(s).` : "No check yet."}</div>
              <div className="mt-1 text-faint">The first check of an instrument only records what is already there, so you are not flooded with old events. Alerts pause while the feed is down.</div>
            </div>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <button onClick={save} disabled={busy} className="rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium text-navy-950 disabled:opacity-60">Save alert settings</button>
          <button onClick={runNow} disabled={busy} className="rounded-md border border-line px-3 py-1.5 text-[13px] disabled:opacity-60">Check now</button>
          {msg && <span className="text-xs text-muted">{msg}</span>}
        </div>
      </Card>
    </div>
  );
}
