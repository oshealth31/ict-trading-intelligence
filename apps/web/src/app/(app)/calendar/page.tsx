"use client";

import clsx from "clsx";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { CalendarOff, ExternalLink, Plus, Trash2 } from "lucide-react";
import {
  centralBankEvents,
  DEFAULT_BLACKOUT,
  filterEvents,
  mergeEvents,
  newsWindows,
  SCHEDULES_CHECKED_ON,
  snapshotEvents,
  type BlackoutRules,
  type CalendarEvent,
  type Impact,
  type NewsWindow,
} from "@ict/calendar";
import { DEFAULT_PROFILE } from "@ict/risk";
import { useMarket } from "@/lib/market-context";
import { useDataMode } from "@/lib/data-mode";
import { api, type CalendarSource } from "@/lib/api";
import { Badge, Card, PageHeader } from "@/components/ui";

const CCYS = ["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD"];
const RANGES = [
  { id: "today", label: "Today", days: 1 },
  { id: "week", label: "7 days", days: 7 },
  { id: "2w", label: "14 days", days: 14 },
  { id: "30d", label: "30 days", days: 30 },
] as const;
const IMPACT_TONE: Record<Impact, "bear" | "gold" | "neutral"> = { high: "bear", medium: "gold", low: "neutral" };
const SOURCE_TONE: Record<CalendarSource["state"], "bull" | "gold" | "bear" | "neutral"> = { live: "bull", cached: "gold", snapshot: "gold", schedule: "neutral", unavailable: "bear" };
const PROV_LABEL: Record<CalendarEvent["provenance"], string> = { "official-feed": "Official file", "official-schedule": "Official schedule", manual: "Added by you" };

function dayKey(t: number, zone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(t * 1000));
}
function clock(t: number, zone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t * 1000));
}
function countdown(sec: number) {
  if (sec < 0) return "now";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** Signed-out view: built in the browser from the stored official schedules (no demo data). */
function offlineCalendar(): { events: CalendarEvent[]; sources: CalendarSource[] } {
  return {
    events: mergeEvents(centralBankEvents(), snapshotEvents("bls"), snapshotEvents("bea")),
    sources: [
      { key: "stored", name: "Stored official schedules", url: "", state: "snapshot", fetchedAt: null, detail: `Central bank, BLS and BEA dates copied from the publishers' pages on ${SCHEDULES_CHECKED_ON}. Sign in to load the live official calendar files and published values.` },
    ],
  };
}

function RuleRow({ impact, rule, editable, onChange }: { impact: Impact; rule: BlackoutRules[Impact]; editable: boolean; onChange: (r: BlackoutRules[Impact]) => void }) {
  const field = (k: "minutesBefore" | "minutesAfter") => (
    <input
      type="number"
      min={0}
      max={720}
      disabled={!editable || !rule}
      value={rule ? rule[k] : 0}
      onChange={(e) => rule && onChange({ ...rule, [k]: Math.max(0, Math.min(720, Math.round(Number(e.target.value) || 0))) })}
      className="num w-14 rounded border border-line bg-navy-950 px-1.5 py-1 text-right text-[13px] disabled:opacity-50"
    />
  );
  return (
    <div className="flex items-center justify-between gap-2 text-[13px]">
      <label className="flex items-center gap-2 capitalize">
        <input type="checkbox" disabled={!editable} checked={!!rule} onChange={(e) => onChange(e.target.checked ? { minutesBefore: 15, minutesAfter: 15 } : null)} />
        {impact}
      </label>
      {rule ? (
        <span className="flex items-center gap-1 text-muted">{field("minutesBefore")} before · {field("minutesAfter")} after</span>
      ) : (
        <span className="text-muted">No restriction</span>
      )}
    </div>
  );
}

function AddEvent({ zone, onAdded }: { zone: string; onAdded: () => void }) {
  const [f, setF] = useState({ title: "", currency: "USD", impact: "high" as Impact, date: "", time: "", previous: "", forecast: "", sourceUrl: "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit() {
    setErr(null);
    if (!f.title.trim() || !f.date || !f.time) return setErr("Title, date and time are required.");
    // Interpret the typed date and time in the display time zone.
    const guess = Date.parse(`${f.date}T${f.time}:00Z`);
    const offset = (Date.parse(new Date(guess).toLocaleString("en-US", { timeZone: zone })) - Date.parse(new Date(guess).toLocaleString("en-US", { timeZone: "UTC" }))) / 1000;
    setBusy(true);
    try {
      await api.addEvent({ title: f.title.trim(), currency: f.currency, impact: f.impact, time: Math.round(guess / 1000 - offset), ...(f.previous ? { previous: f.previous } : {}), ...(f.forecast ? { forecast: f.forecast } : {}), ...(f.sourceUrl ? { sourceUrl: f.sourceUrl } : {}) });
      setF({ ...f, title: "", previous: "", forecast: "", sourceUrl: "" });
      onAdded();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const input = "w-full rounded border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none focus:border-accent";
  return (
    <div className="space-y-2">
      <input placeholder="Event, e.g. Fed Chair testimony" value={f.title} onChange={set("title")} className={input} />
      <div className="grid grid-cols-2 gap-2">
        <select value={f.currency} onChange={set("currency")} className={input}>{CCYS.map((c) => <option key={c}>{c}</option>)}</select>
        <select value={f.impact} onChange={set("impact")} className={input}>{(["high", "medium", "low"] as const).map((c) => <option key={c} value={c}>{c} impact</option>)}</select>
        <input type="date" value={f.date} onChange={set("date")} className={input} />
        <input type="time" value={f.time} onChange={set("time")} className={input} />
        <input placeholder="Previous (optional)" value={f.previous} onChange={set("previous")} className={input} />
        <input placeholder="Forecast (optional)" value={f.forecast} onChange={set("forecast")} className={input} />
      </div>
      <input placeholder="Source link https://… (optional)" value={f.sourceUrl} onChange={set("sourceUrl")} className={input} />
      <p className="text-[11px] text-faint">Time is in {zone}. Your events count toward the news blackout like official ones.</p>
      {err && <p className="text-xs text-bear">{err}</p>}
      <button onClick={submit} disabled={busy} className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium text-navy-950 disabled:opacity-60">
        <Plus className="h-3.5 w-3.5" /> Add event
      </button>
    </div>
  );
}

export default function CalendarPage() {
  const { market } = useMarket();
  const { mode } = useDataMode();
  const live = mode === "live";

  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("2w");
  const [ccys, setCcys] = useState<string[]>([]);
  const [minImpact, setMinImpact] = useState<Impact>("medium");
  const [zone, setZone] = useState(DEFAULT_PROFILE.timezone);
  const [data, setData] = useState<{ events: CalendarEvent[]; windows: NewsWindow[]; sources: CalendarSource[]; notes: string[]; rules: BlackoutRules } | null>(null);
  const [rules, setRules] = useState<BlackoutRules>(DEFAULT_BLACKOUT);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(t);
  }, []);

  const span = useMemo(() => {
    const days = RANGES.find((r) => r.id === range)!.days;
    const start = Math.floor(Date.now() / 1000) - 3 * 3600;
    return { from: start, to: start + days * 86400 + 3 * 3600 };
  }, [range]);

  const load = useCallback(async () => {
    setError(null);
    if (!live) {
      const off = offlineCalendar();
      const events = filterEvents(off.events, { ...span, currencies: ccys, minImpact });
      setData({ events, windows: newsWindows(events, DEFAULT_BLACKOUT), sources: off.sources, notes: ["The calendar shows when releases happen. It does not predict the direction of the market's reaction."], rules: DEFAULT_BLACKOUT });
      return;
    }
    try {
      const [r, p] = await Promise.all([api.calendar(span.from, span.to, ccys, minImpact), api.riskProfile().catch(() => null)]);
      if (p?.timezone) setZone(p.timezone);
      setData(r);
      if (!dirty) setRules(r.rules);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [live, span, ccys, minImpact, dirty]);

  useEffect(() => {
    if (market === "forex") void load();
  }, [load, market]);

  if (market === "deriv") {
    return (
      <>
        <PageHeader title="Economic calendar" />
        <Card>
          <div className="grid place-items-center gap-2 py-10 text-center">
            <CalendarOff className="h-8 w-8 text-faint" />
            <div className="font-medium">Not applicable to synthetic indices</div>
            <p className="max-w-md text-[13px] text-muted">Deriv synthetic indices are generated by Deriv&apos;s random number generator, not by economic news, so the calendar and news blackout windows are switched off in DERIV SYNTHETIC mode.</p>
          </div>
        </Card>
      </>
    );
  }

  const events = data?.events ?? [];
  const feedsLive = live && (data?.sources ?? []).filter((x) => x.key === "bls" || x.key === "bea").every((x) => x.state === "live") && (data?.sources.length ?? 0) > 0;
  const windows = data?.windows ?? [];
  const activeIds = new Set(windows.filter((w) => now >= w.from && now <= w.to).map((w) => w.eventId));
  const nextHigh = events.find((e) => e.impact === "high" && e.time > now);
  const days = new Map<string, CalendarEvent[]>();
  for (const e of events) {
    const k = dayKey(e.time, zone);
    days.set(k, [...(days.get(k) ?? []), e]);
  }

  async function saveRules() {
    setMsg(null);
    try {
      setRules(await api.saveBlackout(rules));
      setDirty(false);
      setMsg("Saved. The risk check uses these windows from now on.");
      void load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <PageHeader
        title="Economic calendar"
        subtitle={`Scheduled releases from free official sources, in ${zone} time. No forecasts of market direction.`}
        actions={feedsLive ? <Badge tone="bull" className="font-mono tracking-wide">OFFICIAL FEEDS</Badge> : <span title="Some dates come from the stored copy of the official schedules; see Sources."><Badge tone="gold" className="font-mono tracking-wide">STORED SCHEDULE</Badge></span>}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2 text-[13px]">
        {RANGES.map((r) => (
          <button key={r.id} onClick={() => setRange(r.id)} className={clsx("rounded-md border px-2.5 py-1", range === r.id ? "border-accent text-accent" : "border-line text-muted")}>{r.label}</button>
        ))}
        <span className="mx-1 h-5 w-px bg-line" />
        {CCYS.map((c) => (
          <button key={c} onClick={() => setCcys(ccys.includes(c) ? ccys.filter((x) => x !== c) : [...ccys, c])} className={clsx("rounded-md border px-2 py-1 font-mono text-xs", ccys.includes(c) ? "border-accent text-accent" : "border-line text-muted")}>{c}</button>
        ))}
        <span className="mx-1 h-5 w-px bg-line" />
        <select value={minImpact} onChange={(e) => setMinImpact(e.target.value as Impact)} className="rounded-md border border-line bg-navy-950 px-2 py-1">
          <option value="high">High impact only</option>
          <option value="medium">Medium and high</option>
          <option value="low">All</option>
        </select>
      </div>

      {error && <Card className="mb-4"><p className="text-[13px] text-bear">Calendar unavailable: {error}. News windows are not being checked; check releases yourself before trading.</p></Card>}

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card padded={false}>
          {events.length === 0 ? (
            <p className="p-6 text-[13px] text-muted">{data ? "No scheduled releases match these filters in this period." : "Loading…"}</p>
          ) : (
            <>
            <ul className="md:hidden">
              {[...days.entries()].map(([day, list]) => (
                <li key={day}>
                  <div className="bg-navy-900/60 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-faint">{day}</div>
                  {list.map((e) => (
                    <div key={e.id} className={clsx("border-b border-line/60 px-3 py-2.5", activeIds.has(e.id) && "bg-bear/10", e.time < now && !activeIds.has(e.id) && "opacity-60")}>
                      <div className="flex items-center gap-2 text-[13px]">
                        <span className="num text-muted">{e.timeKnown ? clock(e.time, zone) : "no fixed time"}</span>
                        <span className="font-mono font-medium">{e.currency}</span>
                        <Badge tone={IMPACT_TONE[e.impact]}>{e.impact}</Badge>
                        {activeIds.has(e.id) ? <span className="text-[11px] text-bear">blackout</span> : e.time > now && e.time - now < 86400 ? <span className="text-[11px] text-accent">in {countdown(e.time - now)}</span> : null}
                      </div>
                      <div className="mt-1 text-[13px]">{e.title}</div>
                      <div className="mt-0.5 text-[11px] text-faint">
                        {PROV_LABEL[e.provenance]}{e.source.url ? <> · <a href={e.source.url} target="_blank" rel="noreferrer" className="hover:text-accent">{e.source.name}</a></> : null}
                      </div>
                      {(e.previous || e.forecast || e.actual) && (
                        <div className="num mt-1 text-[11px] text-muted">Prev {e.previous ?? "—"} · Fcst {e.forecast ?? "—"} · Act {e.actual ?? "—"}</div>
                      )}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[720px] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-faint">
                    {["Time", "Ccy", "Event", "Impact", "Previous", "Forecast", "Actual"].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {[...days.entries()].map(([day, list]) => (
                    <FragmentRows key={day} day={day}>
                      {list.map((e) => (
                        <tr key={e.id} className={clsx("border-b border-line/60 align-top", activeIds.has(e.id) && "bg-bear/10", e.time < now && !activeIds.has(e.id) && "opacity-60")}>
                          <td className="num whitespace-nowrap px-3 py-2 text-muted">
                            {e.timeKnown ? clock(e.time, zone) : `${clock(e.time, zone)}–${clock(e.windowEnd ?? e.time, zone)}`}
                            {e.time > now && e.time - now < 86400 && <div className="text-[11px] text-accent">in {countdown(e.time - now)}</div>}
                            {activeIds.has(e.id) && <div className="text-[11px] text-bear">blackout</div>}
                          </td>
                          <td className="px-3 py-2 font-mono font-medium">{e.currency}</td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>{e.title}</span>
                              {!e.timeKnown && <Badge tone="gold">no fixed time</Badge>}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-faint">
                              <span>{PROV_LABEL[e.provenance]}</span>
                              {e.provenance === "manual" && !e.source.url ? null : e.source.url ? (
                                <a href={e.source.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-accent">{e.source.name}<ExternalLink className="h-3 w-3" /></a>
                              ) : (
                                <span>{e.source.name}</span>
                              )}
                              {e.provenance === "manual" && live && (
                                <button onClick={async () => { await api.deleteEvent(e.id.replace("manual-", "")); void load(); }} className="inline-flex items-center gap-0.5 hover:text-bear"><Trash2 className="h-3 w-3" />remove</button>
                              )}
                            </div>
                            {e.note && <div className="mt-0.5 text-[11px] text-muted">{e.note}</div>}
                          </td>
                          <td className="px-3 py-2"><Badge tone={IMPACT_TONE[e.impact]}>{e.impact}</Badge></td>
                          <td className="num px-3 py-2 text-muted">{e.previous ?? "—"}</td>
                          <td className="num px-3 py-2 text-muted" title={e.forecast ? "" : "No free official source publishes forecasts"}>{e.forecast ?? "—"}</td>
                          <td className="num px-3 py-2">{e.actual ?? "—"}</td>
                        </tr>
                      ))}
                    </FragmentRows>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </Card>

        <div className="space-y-4">
          <Card title="Next high-impact release">
            {nextHigh ? (
              <div>
                <div className="num text-2xl font-semibold text-accent">{countdown(nextHigh.time - now)}</div>
                <div className="mt-1 text-[13px]"><span className="font-mono">{nextHigh.currency}</span> · {nextHigh.title}</div>
                <div className="text-xs text-muted">{dayKey(nextHigh.time, zone)}, {nextHigh.timeKnown ? clock(nextHigh.time, zone) : "no fixed time"}</div>
              </div>
            ) : (
              <p className="text-[13px] text-muted">None in this period with these filters.</p>
            )}
          </Card>

          <Card title="News blackout rules">
            <div className="space-y-2.5">
              {(["high", "medium", "low"] as const).map((k) => (
                <RuleRow key={k} impact={k} rule={rules[k]} editable={live} onChange={(r) => { setRules({ ...rules, [k]: r }); setDirty(true); }} />
              ))}
            </div>
            {live ? (
              <button onClick={saveRules} disabled={!dirty} className="mt-3 rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium text-navy-950 disabled:opacity-50">Save rules</button>
            ) : (
              <p className="mt-3 text-xs text-muted">Sign in to change these. Defaults shown.</p>
            )}
            {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
            <p className="mt-3 text-xs text-muted">During a window, a confirmed setup in an affected currency becomes NO TRADE, and position sizing fails the news check. The system does not predict news direction.</p>
          </Card>

          {live && (
            <Card title="Add your own event">
              <AddEvent zone={zone} onAdded={() => void load()} />
            </Card>
          )}

          <Card title="Sources">
            <ul className="space-y-2.5 text-[12px]">
              {(data?.sources ?? []).map((s) => (
                <li key={s.key}>
                  <div className="flex items-center justify-between gap-2">
                    {s.url ? <a href={s.url} target="_blank" rel="noreferrer" className="font-medium hover:text-accent">{s.name}</a> : <span className="font-medium">{s.name}</span>}
                    <Badge tone={SOURCE_TONE[s.state]}>{s.state}</Badge>
                  </div>
                  <div className="text-muted">{s.detail}</div>
                  {s.fetchedAt && <div className="text-faint">Copy from {dayKey(s.fetchedAt, zone)} {clock(s.fetchedAt, zone)}</div>}
                </li>
              ))}
            </ul>
            <ul className="mt-3 list-disc space-y-1 pl-4 text-[11px] text-faint">
              {(data?.notes ?? []).map((n) => <li key={n}>{n}</li>)}
              <li>Coverage: Fed, ECB, BoE and BoJ decisions plus US data (NFP, CPI, PPI, GDP, PCE, JOLTS). Add other events yourself.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}

function FragmentRows({ day, children }: { day: string; children: ReactNode }) {
  return (
    <>
      <tr className="bg-navy-900/60">
        <td colSpan={7} className="px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-faint">{day}</td>
      </tr>
      {children}
    </>
  );
}
