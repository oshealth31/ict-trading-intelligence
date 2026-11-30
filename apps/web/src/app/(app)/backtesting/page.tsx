"use client";

import clsx from "clsx";
import { useCallback, useEffect, useState } from "react";
import { Play, Trash2 } from "lucide-react";
import type { DiscoveredInstrument } from "@ict/market-data";
import { ALL_MODELS, MODELS, strategiesFor } from "@ict/ict-models";
import type { TickReport } from "@ict/backtest";
import { DEFAULT_PROFILE } from "@ict/risk";
import { useMarket } from "@/lib/market-context";
import { useDataMode } from "@/lib/data-mode";
import { api, type BacktestRun } from "@/lib/api";
import { Badge, Card, PageHeader } from "@/components/ui";
import { BreakdownTable, EquityCurve, StatTiles, VerdictBadge, pct, r } from "@/components/stats-ui";
import { BacktestReplay } from "@/components/backtest-replay";

const SIZES = [
  { bars: 1000, label: "1,000 bars (~3.5 days)" },
  { bars: 2000, label: "2,000 bars (~1 week)" },
  { bars: 4000, label: "4,000 bars (~2 weeks)" },
  { bars: 8000, label: "8,000 bars (~4 weeks)" },
];

const OUTCOME_LABEL: Record<string, string> = { target: "Target", stop: "Stop", "stop-out": "Stop out (full stake)", time: "Time exit", expired: "Expired", missed: "Missed", open: "Still open", "no-contract": "No contract fits", skipped: "Skipped (position open)" };
const REGIME_LABEL: Record<string, string> = { low: "Low volatility", normal: "Normal volatility", high: "High volatility" };
const input = "w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none focus:border-accent";

function when(t: number | null, zone: string) {
  if (!t) return "—";
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t * 1000));
}

export default function BacktestingPage() {
  const { market } = useMarket();
  const { mode } = useDataMode();
  const live = mode === "live";
  const zone = DEFAULT_PROFILE.timezone;

  const [instruments, setInstruments] = useState<DiscoveredInstrument[]>([]);
  const [symbol, setSymbol] = useState("");
  // Synthetics: only the strategies that apply to the selected index's family.
  const family = market === "deriv" ? (instruments.find((i) => i.apiSymbol === symbol)?.family ?? null) : null;
  const available = market === "deriv" ? strategiesFor(family).applicable.map((s) => s.model) : MODELS.filter((m) => m.markets.includes(market));
  const [models, setModels] = useState<string[]>(available.map((m) => m.id));
  const [bars, setBars] = useState(4000);
  // Synthetics (Deriv Stage G): contracts simulated on real ticks by default.
  const [execution, setExecution] = useState<"ticks" | "bars">("ticks");
  const [days, setDays] = useState(3);
  const [cost, setCost] = useState(market === "forex" ? "1" : "0");
  const [runs, setRuns] = useState<BacktestRun[]>([]);
  const [selected, setSelected] = useState<BacktestRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCost(market === "forex" ? "1" : "0");
    setSymbol("");
  }, [market]);

  const availableKey = available.map((m) => m.id).join(",");
  useEffect(() => {
    setModels(availableKey ? availableKey.split(",") : []);
  }, [availableKey]);

  const loadRuns = useCallback(async () => {
    const list = await api.backtests();
    setRuns(list.runs);
    return list.runs;
  }, []);

  useEffect(() => {
    if (!live) return;
    void api.instruments(market).then((r) => {
      const open = r.instruments.filter((i) => !i.isSuspended);
      setInstruments(open);
      setSymbol((s) => s || open[0]?.apiSymbol || "");
    }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    void loadRuns().then((list) => {
      const first = list.find((x) => x.market === market);
      if (first) void api.backtest(first.id).then(setSelected);
      else setSelected(null);
    }).catch(() => undefined);
  }, [live, market, loadRuns]);

  // Poll the selected run while it works.
  useEffect(() => {
    if (!selected || selected.status === "done" || selected.status === "failed") return;
    const t = setInterval(async () => {
      const r = await api.backtest(selected.id).catch(() => null);
      if (!r) return;
      setSelected(r);
      if (r.status === "done" || r.status === "failed") void loadRuns();
    }, 1500);
    return () => clearInterval(t);
  }, [selected, loadRuns]);

  async function start() {
    setError(null);
    setBusy(true);
    try {
      const c = Number(cost);
      const run = await api.startBacktest({ symbol, models, bars, ...(market === "forex" ? { costPips: c } : execution === "ticks" ? { execution, days } : { costPoints: c, execution }) });
      setSelected(run);
      void loadRuns();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const nameOf = (sym: string) => instruments.find((i) => i.apiSymbol === sym)?.forexSymbol ?? instruments.find((i) => i.apiSymbol === sym)?.name ?? sym;
  const rep = selected?.report ?? null;
  const tick = rep && (rep as TickReport).execution === "ticks" ? (rep as TickReport) : null;
  const dec = instruments.find((i) => i.apiSymbol === selected?.apiSymbol)?.decimals ?? 5;
  const px = (v: number) => v.toFixed(dec);
  const marketRuns = runs.filter((x) => x.market === market);

  if (!live) {
    return (
      <>
        <PageHeader title="Backtesting" subtitle="Bar-by-bar replay of the ICT models on real history, without look-ahead." />
        <Card><p className="text-[13px] text-muted">Sign in to run backtests. They use real Deriv history and are saved to your account.</p></Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={market === "forex" ? "Backtesting" : "Synthetic backtesting"}
        subtitle="Replays history one 5-minute bar at a time. The models only see bars that had closed; fills and exits use later bars only."
        actions={<Badge tone="bull" className="font-mono tracking-wide">REAL HISTORY</Badge>}
      />

      <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
        <div className="space-y-4">
          <Card title="New backtest">
            <div className="space-y-3">
              <label className="block">
                <span className="text-[11px] uppercase tracking-wider text-faint">Instrument</span>
                <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className={`${input} mt-1`}>
                  {instruments.map((i) => <option key={i.apiSymbol} value={i.apiSymbol}>{i.forexSymbol ?? i.name}</option>)}
                </select>
              </label>
              {market === "deriv" && (
                <label className="block">
                  <span className="text-[11px] uppercase tracking-wider text-faint">Execution</span>
                  <select value={execution} onChange={(e) => setExecution(e.target.value as "ticks" | "bars")} className={`${input} mt-1`}>
                    <option value="ticks">Deriv contracts on real ticks (recommended)</option>
                    <option value="bars">5-minute bars, price-based</option>
                  </select>
                </label>
              )}
              {market === "deriv" && execution === "ticks" ? (
                <label className="block">
                  <span className="text-[11px] uppercase tracking-wider text-faint">Tick history</span>
                  <select value={days} onChange={(e) => setDays(Number(e.target.value))} className={`${input} mt-1`}>
                    {[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>Last {d} day{d === 1 ? "" : "s"}</option>)}
                  </select>
                </label>
              ) : (
                <label className="block">
                  <span className="text-[11px] uppercase tracking-wider text-faint">History</span>
                  <select value={bars} onChange={(e) => setBars(Number(e.target.value))} className={`${input} mt-1`}>
                    {SIZES.map((s) => <option key={s.bars} value={s.bars}>{s.label}</option>)}
                  </select>
                </label>
              )}
              {!(market === "deriv" && execution === "ticks") && (
              <label className="block">
                <span className="text-[11px] uppercase tracking-wider text-faint">{market === "forex" ? "Spread + slippage per trade" : "Cost per trade"}</span>
                <div className="mt-1 flex items-center gap-2">
                  <input value={cost} onChange={(e) => setCost(e.target.value)} inputMode="decimal" className={`${input} num`} />
                  <span className="text-xs text-faint">{market === "forex" ? "pips" : "points"}</span>
                </div>
              </label>
              )}
              {market === "deriv" && execution === "ticks" && <p className="text-[11px] text-faint">Costs are Deriv's own commission, and each contract is sized and closed as Deriv would: spikes through the stop show their real loss.</p>}
              <div>
                <div className="mb-1 text-[11px] uppercase tracking-wider text-faint">Models</div>
                <div className="space-y-1">
                  {available.map((m) => (
                    <label key={m.id} className="flex items-center gap-2 text-[13px]">
                      <input type="checkbox" checked={models.includes(m.id)} onChange={(e) => setModels(e.target.checked ? [...models, m.id] : models.filter((x) => x !== m.id))} />
                      {m.name}
                    </label>
                  ))}
                </div>
              </div>
              {error && <p className="text-xs text-bear">{error}</p>}
              <button onClick={start} disabled={busy || !symbol || !models.length} className="flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-2 text-[13px] font-medium text-navy-950 disabled:opacity-50">
                <Play className="h-3.5 w-3.5" /> Run backtest
              </button>
              <p className="text-[11px] text-faint">Runs on the server, one at a time. Larger runs take a minute or two.</p>
            </div>
          </Card>

          <Card title="Previous runs" padded={false}>
            {marketRuns.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-muted">None yet.</p>
            ) : (
              <ul>
                {marketRuns.map((x) => (
                  <li key={x.id} className={clsx("flex items-center gap-2 border-b border-line/60 px-4 py-2 text-[13px] last:border-0", selected?.id === x.id && "bg-navy-800/60")}>
                    <button className="min-w-0 flex-1 text-left" onClick={() => void api.backtest(x.id).then(setSelected)}>
                      <div className="truncate font-medium">{nameOf(x.apiSymbol)} · {x.params.execution === "ticks" ? `${x.params.days} day${x.params.days === 1 ? "" : "s"} on ticks` : `${x.params.bars.toLocaleString()} bars`}</div>
                      <div className="text-[11px] text-muted">{when(x.createdAt, zone)} · {x.status === "done" ? `${x.report?.overall.trades ?? 0} trades, ${r(x.report?.overall.expectancyR)}` : x.status}</div>
                    </button>
                    <button onClick={async () => { await api.deleteBacktest(x.id); if (selected?.id === x.id) setSelected(null); void loadRuns(); }} className="text-faint hover:text-bear" aria-label="Delete run"><Trash2 className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-4">
          {!selected && <Card><p className="text-[13px] text-muted">Choose an instrument and models, then run a backtest. Results are measured in R: 1R is the amount risked on a trade.</p></Card>}

          {selected && selected.status !== "done" && (
            <Card title={`${nameOf(selected.apiSymbol)} · ${selected.params.execution === "ticks" ? `${selected.params.days} days on ticks` : `${selected.params.bars.toLocaleString()} bars`}`}>
              {selected.status === "failed" ? (
                <p className="text-[13px] text-bear">Backtest failed: {selected.error}</p>
              ) : (
                <>
                  <div className="mb-2 flex justify-between text-[13px]">
                    <span>{selected.status === "queued" ? `Queued${selected.queuePosition && selected.queuePosition > 0 ? ` (${selected.queuePosition} ahead)` : ""}` : selected.status === "loading" ? (selected.params.execution === "ticks" ? "Loading candles and tick history…" : "Loading history…") : "Replaying bar by bar…"}</span>
                    <span className="num text-muted">{Math.round(selected.progress * 100)}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-navy-700"><div className="h-1.5 rounded-full bg-accent transition-all" style={{ width: `${Math.max(2, selected.progress * 100)}%` }} /></div>
                </>
              )}
            </Card>
          )}

          {selected && selected.status === "done" && rep && (
            <>
              <Card title={`${nameOf(selected.apiSymbol)} · ${when(selected.periodFrom, zone)} → ${when(selected.periodTo, zone)}`} action={<span className="text-xs text-muted">{selected.params.costLabel} cost</span>}>
                <StatTiles s={rep.overall} />
                <div className="mt-4"><EquityCurve points={rep.equity} /></div>
                <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted">
                  {Object.entries(rep.outcomes).filter(([, n]) => n > 0).map(([k, n]) => <span key={k}>{OUTCOME_LABEL[k]}: <span className="num text-ink">{n}</span></span>)}
                  {rep.avgBarsHeld !== null && <span>Average hold: <span className="num text-ink">{rep.avgBarsHeld}</span> bars</span>}
                </div>
              </Card>

              <BacktestReplay key={selected.id} run={selected} zone={zone} />

              <Card title="By model" padded={false}>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-[13px]">
                    <thead>
                      <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-faint">
                        {["Model", "Confirmed", "Trades", "Win", "Expectancy", "PF", "Verdict"].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {rep.byModel.map((m) => (
                        <tr key={m.modelId} className="border-b border-line/60 align-top last:border-0">
                          <td className="px-3 py-2 font-medium">{m.modelName}</td>
                          <td className="num px-3 py-2 text-muted">{m.confirmedSetups}</td>
                          <td className="num px-3 py-2">{m.stats.trades}</td>
                          <td className="num px-3 py-2 text-muted">{pct(m.stats.winRate)}</td>
                          <td className={clsx("num px-3 py-2", (m.stats.expectancyR ?? 0) > 0 ? "text-bull" : (m.stats.expectancyR ?? 0) < 0 ? "text-bear" : "")}>{r(m.stats.expectancyR)}</td>
                          <td className="num px-3 py-2 text-muted">{m.stats.profitFactor?.toFixed(2) ?? "—"}</td>
                          <td className="px-3 py-2"><VerdictBadge v={m.validation.verdict} /><div className="mt-1 max-w-xs text-[11px] text-muted">{m.validation.reason}</div></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="border-t border-line px-4 py-2 text-[11px] text-faint">A model is marked validated only with 30+ trades, a 95% interval above zero and a positive result in the most recent 30% of trades. Validation describes past data on this instrument; it does not predict future results.</p>
              </Card>

              {tick && (
                <div className="grid gap-4 xl:grid-cols-2">
                  <Card title="By volatility regime">
                    <BreakdownTable rows={tick.byRegime.map((g) => ({ ...g, key: REGIME_LABEL[g.key] ?? g.key }))} label="Regime" />
                    <p className="mt-2 text-[11px] text-faint">Regimes are thirds of the realised volatility in the hour before each decision across this run. A strategy that only works in one regime is not a general edge.</p>
                  </Card>
                  <Card title="Deriv contract effects">
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-[13px]">
                      <dt className="text-faint">Average multiplier</dt>
                      <dd className="num">{tick.contract.avgMultiplier === null ? "—" : `×${Math.round(tick.contract.avgMultiplier)}`}</dd>
                      <dt className="text-faint">Commission per trade</dt>
                      <dd className="num">{tick.contract.avgCommissionR === null ? "—" : r(tick.contract.avgCommissionR)}</dd>
                      <dt className="text-faint">Stops worse than −1R (jumped)</dt>
                      <dd className="num">{tick.contract.stopsWithSlippage}</dd>
                      <dt className="text-faint">Stop outs (full stake lost)</dt>
                      <dd className="num">{tick.contract.stopOuts}</dd>
                      <dt className="text-faint">Worst trade</dt>
                      <dd className="num text-bear">{tick.contract.worstR === null ? "—" : r(tick.contract.worstR)}</dd>
                    </dl>
                  </Card>
                </div>
              )}

              <div className="grid gap-4 xl:grid-cols-2">
                <Card title={market === "forex" ? "By session (at fill)" : "By time of day (UTC)"}><BreakdownTable rows={rep.bySession} label={market === "forex" ? "Session" : "Block"} /></Card>
                <Card title="By direction"><BreakdownTable rows={rep.byDirection} label="Direction" /></Card>
              </div>

              <Card title={`Trades (${selected.trades?.length ?? 0})`} padded={false}>
                <div className="max-h-[420px] overflow-auto">
                  <table className="w-full min-w-[720px] text-[13px]">
                    <thead className="sticky top-0 bg-navy-900">
                      <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-faint">
                        {["Decided", "Model", "Side", "Entry", "Stop", "Target", "Outcome", "Result"].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {[...(selected.trades ?? [])].reverse().slice(0, 300).map((t) => (
                        <tr key={t.id} className="border-b border-line/60">
                          <td className="num px-3 py-1.5 text-muted">{when(t.decidedAt, zone)}</td>
                          <td className="px-3 py-1.5">{ALL_MODELS.find((m) => m.id === t.modelId)?.name ?? t.modelId}</td>
                          <td className="px-3 py-1.5"><Badge tone={t.direction === "bullish" ? "bull" : "bear"}>{t.direction === "bullish" ? "BUY" : "SELL"}</Badge></td>
                          <td className="num px-3 py-1.5">{px(t.entry)}</td>
                          <td className="num px-3 py-1.5 text-muted">{px(t.stop)}</td>
                          <td className="num px-3 py-1.5 text-muted">{px(t.target)}</td>
                          <td className="px-3 py-1.5 text-muted">{OUTCOME_LABEL[t.outcome]}</td>
                          <td className={clsx("num px-3 py-1.5", (t.r ?? 0) > 0 ? "text-bull" : (t.r ?? 0) < 0 ? "text-bear" : "text-muted")}>{t.r === null ? "—" : r(t.r)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card title="How this was tested">
                <ul className="list-disc space-y-1 pl-4 text-[12px] text-muted">{selected.notes.map((n) => <li key={n}>{n}</li>)}</ul>
              </Card>
            </>
          )}
        </div>
      </div>
    </>
  );
}
