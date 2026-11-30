"use client";

import clsx from "clsx";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, TriangleAlert, XCircle } from "lucide-react";
import { FOREX_INSTRUMENTS, formatPrice } from "@ict/core";
import { DEFAULT_PROFILE, evaluate, positionSize, ratesNeeded, summarise, type RiskCheck, type RiskEvaluation, type RiskProfile, type RiskSummary, type SizeResult } from "@ict/risk";
import { demoForexQuotes } from "@ict/demo-data";
import { useMarket } from "@/lib/market-context";
import { SyntheticCalculator } from "@/components/synthetic-calculator";
import { useDataMode } from "@/lib/data-mode";
import { api, type TradeRow } from "@/lib/api";
import { Badge, Card, PageHeader, ProvenanceTag, Stat, Table, Td } from "@/components/ui";

const money = (p: RiskProfile, v: number) => `${v < 0 ? "−" : ""}${p.accountCurrency} ${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ICON = { pass: <CheckCircle2 className="h-4 w-4 shrink-0 text-bull" />, fail: <XCircle className="h-4 w-4 shrink-0 text-bear" />, warn: <TriangleAlert className="h-4 w-4 shrink-0 text-gold" /> };

function Meter({ label, used, limit, fmt }: { label: string; used: number; limit: number; fmt: (v: number) => string }) {
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between text-[13px]"><span>{label}</span><span className="num text-muted">{fmt(used)} / {fmt(limit)}</span></div>
      <div className="mt-1.5 h-1.5 rounded-full bg-navy-700"><div className={clsx("h-1.5 rounded-full", pct >= 100 ? "bg-bear" : pct >= 70 ? "bg-gold" : "bg-bull")} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

function Num({ label, value, onChange, step = "any", suffix }: { label: string; value: string; onChange: (v: string) => void; step?: string; suffix?: string }) {
  return (
    <label className="block">
      <span className="text-[11px] uppercase tracking-wider text-faint">{label}</span>
      <div className="mt-1 flex items-center rounded-md border border-line bg-navy-950 focus-within:border-accent">
        <input value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" step={step} className="num w-full bg-transparent px-2 py-1.5 text-[13px] outline-none" />
        {suffix && <span className="pr-2 text-xs text-faint">{suffix}</span>}
      </div>
    </label>
  );
}

function Checks({ checks }: { checks: RiskCheck[] }) {
  return (
    <ul className="space-y-1.5">
      {checks.map((c) => (
        <li key={c.id} className="flex items-start gap-2 text-[13px]">
          {ICON[c.result]}
          <div><div>{c.label}</div><div className="text-xs text-muted">{c.detail}</div></div>
        </li>
      ))}
    </ul>
  );
}

const PROFILE_FIELDS: Array<{ key: keyof RiskProfile; label: string; suffix?: string }> = [
  { key: "balance", label: "Account balance" },
  { key: "riskPct", label: "Risk per trade", suffix: "%" },
  { key: "maxRiskPct", label: "Hard cap per trade", suffix: "%" },
  { key: "maxDailyLossPct", label: "Max daily loss", suffix: "%" },
  { key: "maxWeeklyLossPct", label: "Max weekly loss", suffix: "%" },
  { key: "maxTradesPerDay", label: "Max trades per day" },
  { key: "minRR", label: "Minimum reward : risk", suffix: "R" },
  { key: "cooldownMinutes", label: "Cooldown after a loss", suffix: "min" },
  { key: "maxConsecutiveLosses", label: "Stop after losses in a row" },
  { key: "maxCorrelatedRiskPct", label: "Max correlated risk", suffix: "%" },
];

export default function RiskPage() {
  const { market } = useMarket();
  const { mode, reason } = useDataMode();
  const live = mode === "live";

  const [profile, setProfile] = useState<RiskProfile>(DEFAULT_PROFILE);
  const [form, setForm] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<RiskSummary | null>(null);
  const [open, setOpen] = useState<TradeRow[]>([]);
  const [recent, setRecent] = useState<TradeRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const [symbol, setSymbol] = useState("EUR/USD");
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [riskPct, setRiskPct] = useState("");
  const [result, setResult] = useState<{ size: SizeResult; evaluation: RiskEvaluation } | null>(null);
  const [calcError, setCalcError] = useState<string | null>(null);
  const [exits, setExits] = useState<Record<string, string>>({});
  const [pnls, setPnls] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!live) {
      setProfile(DEFAULT_PROFILE);
      setSummary(summarise(DEFAULT_PROFILE, [], Math.floor(Date.now() / 1000)));
      setOpen([]);
      setRecent([]);
      return;
    }
    const s = await api.riskStatus();
    setProfile(s.profile);
    setSummary(s.summary);
    setOpen(s.open);
    setRecent(s.recent);
  }, [live]);

  useEffect(() => {
    void load().catch((e: Error) => setMsg(e.message));
  }, [load]);
  useEffect(() => setForm(Object.fromEntries(PROFILE_FIELDS.map((f) => [f.key, String(profile[f.key])]))), [profile]);
  useEffect(() => {
    const q = demoForexQuotes.find((x) => x.instrument === symbol);
    if (!live && q && !entry) setEntry(String(q.price));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, live]);

  async function saveProfile() {
    setMsg(null);
    if (!live) return setMsg("Sign in with the API running to save your profile.");
    try {
      const p = await api.saveRiskProfile(Object.fromEntries(Object.entries(form).map(([k, v]) => [k, Number(v)])));
      setProfile(p);
      setMsg("Profile saved.");
      void load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Save failed");
    }
  }

  async function calculate() {
    setCalcError(null);
    setResult(null);
    const e = Number(entry), s = Number(stop), t = target ? Number(target) : null, r = riskPct ? Number(riskPct) : undefined;
    if (!(e > 0) || !(s > 0) || e === s) return setCalcError("Enter an entry and a different stop price.");
    try {
      if (live) {
        const res = await api.riskSize({ symbol: `frx${symbol.replace("/", "")}`, entry: e, stop: s, target: t, riskPct: r });
        setResult(res);
      } else {
        const rates = Object.fromEntries(ratesNeeded(symbol, DEFAULT_PROFILE.accountCurrency).map((p) => [p, demoForexQuotes.find((q) => q.instrument === p)!.price]));
        const size = positionSize({ symbol, accountCurrency: "USD", balance: DEFAULT_PROFILE.balance, riskPct: Math.min(r ?? DEFAULT_PROFILE.riskPct, DEFAULT_PROFILE.maxRiskPct), entry: e, stop: s, target: t, rates });
        const evaluation = evaluate(DEFAULT_PROFILE, [], { symbol, market: "forex", direction: e > s ? "long" : "short", riskAmount: size.actualRisk, rr: size.rr }, Math.floor(Date.now() / 1000));
        setResult({ size, evaluation });
      }
    } catch (err) {
      setCalcError(err instanceof Error ? err.message : "Calculation failed");
    }
  }

  async function logIt() {
    if (!result || !live) return;
    try {
      await api.logTrade({ symbol: `frx${symbol.replace("/", "")}`, direction: Number(entry) > Number(stop) ? "long" : "short", lots: result.size.lots, entry: Number(entry), stop: Number(stop), target: target ? Number(target) : null });
      setMsg("Trade logged. Limits now include its risk.");
      setResult(null);
      void load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not log the trade");
    }
  }

  async function closeIt(id: string) {
    const exit = Number(exits[id]);
    if (!(exit > 0)) return setMsg("Enter the exit price.");
    try {
      const actual = pnls[id] !== undefined && pnls[id] !== "" ? Number(pnls[id]) : null;
      if (actual !== null && !Number.isFinite(actual)) return setMsg("The P/L must be a number.");
      await api.closeTrade(id, exit, actual);
      setMsg("Trade closed.");
      void load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not close the trade");
    }
  }

  const s = summary;
  const decimals = FOREX_INSTRUMENTS.find((i) => i.symbol === symbol)?.displayDecimals ?? 5;

  return (
    <>
      <PageHeader
        title="Risk management"
        subtitle={live ? "Your limits are checked before any setup is shown as a recommendation." : `Showing demo data: ${reason ?? "checking connection"}.`}
        actions={live ? null : <ProvenanceTag p="demo" />}
      />
      {msg && <p className="mb-3 rounded-lg border border-line bg-navy-800 px-3 py-2 text-xs text-muted">{msg}</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Balance" value={money(profile, profile.balance)} hint={`Risk ${profile.riskPct}% per trade = ${money(profile, (profile.balance * profile.riskPct) / 100)}`} />
        <Stat label="Today" value={s ? money(profile, s.todayPnl) : "—"} tone={s && s.todayPnl < 0 ? "bear" : s && s.todayPnl > 0 ? "bull" : undefined} hint={s ? `${s.tradesToday} of ${profile.maxTradesPerDay} trades` : undefined} />
        <Stat label="This week" value={s ? money(profile, s.weekPnl) : "—"} tone={s && s.weekPnl < 0 ? "bear" : s && s.weekPnl > 0 ? "bull" : undefined} />
        <Stat label="Room before daily limit" value={s ? money(profile, s.dailyRoom) : "—"} hint="After today's losses and open risk" tone={s && s.dailyRoom <= 0 ? "bear" : undefined} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card title={market === "deriv" ? "Contract size calculator" : "Position size calculator"} action={<Badge tone="accent">{market === "deriv" ? (live ? "Live Deriv terms" : "Needs live data") : live ? "Live rates from Deriv" : "Demo rates"}</Badge>}>
          {market === "deriv" ? (
            <SyntheticCalculator live={live} onLogged={(m) => { setMsg(m); void load(); }} />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <label className="block">
                  <span className="text-[11px] uppercase tracking-wider text-faint">Pair</span>
                  <select value={symbol} onChange={(e) => { setSymbol(e.target.value); setEntry(""); setResult(null); }} className="mt-1 w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none">
                    {FOREX_INSTRUMENTS.map((i) => <option key={i.symbol}>{i.symbol}</option>)}
                  </select>
                </label>
                <Num label="Entry" value={entry} onChange={setEntry} />
                <Num label="Stop loss" value={stop} onChange={setStop} />
                <Num label="Target (optional)" value={target} onChange={setTarget} />
                <Num label="Risk % (optional)" value={riskPct} onChange={setRiskPct} suffix={`default ${profile.riskPct}%`} />
                <div className="flex items-end"><button onClick={() => void calculate()} className="w-full rounded-md bg-accent py-2 text-xs font-medium text-white">Calculate</button></div>
              </div>
              {calcError && <p className="mt-3 text-xs text-bear">{calcError}</p>}
              {result && (
                <div className="mt-4 space-y-4">
                  <div className="grid grid-cols-2 gap-3 rounded-lg border border-line p-3 sm:grid-cols-4">
                    <div><div className="text-[10px] uppercase tracking-wider text-faint">Lots</div><div className="num text-lg font-semibold">{result.size.lots.toFixed(2)}</div></div>
                    <div><div className="text-[10px] uppercase tracking-wider text-faint">Risk</div><div className="num text-[13px]">{money(profile, result.size.actualRisk)} ({result.size.actualRiskPct}%)</div></div>
                    <div><div className="text-[10px] uppercase tracking-wider text-faint">Stop</div><div className="num text-[13px]">{result.size.stopPips} pips</div></div>
                    <div><div className="text-[10px] uppercase tracking-wider text-faint">Pip value / lot</div><div className="num text-[13px]">{money(profile, result.size.pipValuePerLot)}</div></div>
                    {result.size.rr !== null && <div><div className="text-[10px] uppercase tracking-wider text-faint">Reward : risk</div><div className="num text-[13px]">1 : {result.size.rr}</div></div>}
                    {result.size.rewardAmount !== null && <div><div className="text-[10px] uppercase tracking-wider text-faint">Reward at target</div><div className="num text-[13px] text-bull">{money(profile, result.size.rewardAmount)}</div></div>}
                  </div>
                  {result.size.notes.map((n) => <p key={n} className="text-xs text-gold">{n}</p>)}
                  <div className={clsx("rounded-lg border px-3 py-2 text-[13px] font-medium", result.evaluation.allowed ? "border-bull/30 bg-bull-soft text-bull" : "border-bear/30 bg-bear-soft text-bear")}>
                    {result.evaluation.allowed ? "Within your risk rules." : "Blocked by your risk rules. The system will not recommend this trade."}
                  </div>
                  <Checks checks={result.evaluation.checks} />
                  {live && result.evaluation.allowed && result.size.lots > 0 && (
                    <button onClick={() => void logIt()} className="rounded-md border border-line px-3 py-1.5 text-xs text-accent">I placed this trade manually: log it</button>
                  )}
                </div>
              )}
              <p className="mt-3 text-[11px] text-faint">Lots = (balance × risk %) ÷ (stop in pips × pip value per lot), rounded down to 0.01. Pip value uses each pair's own pip size and live conversion to {profile.accountCurrency}.</p>
            </>
          )}
        </Card>

        <div className="space-y-4">
          <Card title="Today's limits">
            {s ? (
              <div className="space-y-4">
                <Meter label="Daily loss (incl. open risk)" used={Math.max(0, -s.todayPnl) + s.openRisk} limit={s.dailyLossLimit} fmt={(v) => money(profile, v)} />
                <Meter label="Weekly loss" used={Math.max(0, -s.weekPnl)} limit={s.weeklyLossLimit} fmt={(v) => money(profile, v)} />
                <Meter label="Trades today" used={s.tradesToday} limit={profile.maxTradesPerDay} fmt={(v) => String(v)} />
                <Meter label="Losses in a row today" used={s.consecutiveLossesToday} limit={profile.maxConsecutiveLosses} fmt={(v) => String(v)} />
              </div>
            ) : (
              <p className="text-xs text-muted">Loading…</p>
            )}
          </Card>
          <Card title="Your risk rules" action={<button onClick={() => void saveProfile()} disabled={!live} className="rounded-md bg-accent px-3 py-1 text-xs text-white disabled:bg-navy-700 disabled:text-faint">Save</button>}>
            <div className="grid grid-cols-2 gap-3">
              {PROFILE_FIELDS.map((f) => <Num key={f.key} label={f.label} value={form[f.key] ?? ""} onChange={(v) => setForm((x) => ({ ...x, [f.key]: v }))} suffix={f.suffix} />)}
            </div>
            <p className="mt-3 text-[11px] text-faint">Account currency {profile.accountCurrency} · days counted in {profile.timezone}. Conservative defaults: 0.5% per trade, 2% daily, 5% weekly.</p>
          </Card>
        </div>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card title={`Open trades (${open.length})`} padded={false}>
          {open.length ? (
            <Table head={["Instrument", "Side", "Size", "Entry", "Stop", "Risk", "Close at"]}>
              {open.map((t) => {
                const d = FOREX_INSTRUMENTS.find((i) => i.symbol === t.symbol)?.displayDecimals ?? (t.contract ? Math.max(2, String(t.entry).split(".")[1]?.length ?? 2) : 5);
                return (
                  <tr key={t.id}>
                    <Td className="font-medium">{t.symbol}</Td>
                    <Td><Badge tone={t.direction === "long" ? "bull" : "bear"}>{t.direction}</Badge></Td>
                    <Td className="num">{t.contract ? `${t.contract.stake} ×${t.contract.multiplier}` : t.lots}</Td>
                    <Td className="num">{formatPrice(t.entry, d)}</Td>
                    <Td className="num">{formatPrice(t.stop, d)}</Td>
                    <Td className="num">{money(profile, t.riskAmount)}{t.contract && <span className="block text-[10px] text-faint">worst {money(profile, t.contract.worstCase)}</span>}</Td>
                    <Td>
                      <span className="flex gap-1">
                        <input value={exits[t.id] ?? ""} onChange={(e) => setExits((x) => ({ ...x, [t.id]: e.target.value }))} placeholder="exit" className="num w-20 rounded border border-line bg-navy-950 px-1.5 py-0.5 text-xs outline-none" />
                        {t.contract && <input value={pnls[t.id] ?? ""} onChange={(e) => setPnls((x) => ({ ...x, [t.id]: e.target.value }))} placeholder="P/L (opt.)" title="Actual result from your Deriv statement, if you have it" className="num w-20 rounded border border-line bg-navy-950 px-1.5 py-0.5 text-xs outline-none" />}
                        <button onClick={() => void closeIt(t.id)} className="text-xs text-accent">Close</button>
                      </span>
                    </Td>
                  </tr>
                );
              })}
            </Table>
          ) : (
            <p className="p-4 text-[13px] text-muted">No open trades logged.</p>
          )}
        </Card>
        <Card title="Recently closed" padded={false}>
          {recent.length ? (
            <Table head={["Instrument", "Side", "Size", "Exit", "P&L"]}>
              {recent.map((t) => (
                <tr key={t.id}>
                  <Td className="font-medium">{t.symbol}</Td>
                  <Td className="text-muted">{t.direction}</Td>
                  <Td className="num">{t.contract ? `${t.contract.stake} ×${t.contract.multiplier}` : t.lots}</Td>
                  <Td className="num">{t.exit !== null ? formatPrice(t.exit, FOREX_INSTRUMENTS.find((i) => i.symbol === t.symbol)?.displayDecimals ?? 5) : "—"}</Td>
                  <Td className={clsx("num", (t.pnl ?? 0) >= 0 ? "text-bull" : "text-bear")}>{t.pnl !== null ? money(profile, t.pnl) : "—"}</Td>
                </tr>
              ))}
            </Table>
          ) : (
            <p className="p-4 text-[13px] text-muted">No closed trades in the last 10 days.</p>
          )}
        </Card>
      </div>
      <p className="mt-3 text-[11px] text-faint">Analysis only: log trades you placed yourself so the daily, weekly, cooldown and streak limits reflect reality.{market === "forex" ? ` Prices shown with ${decimals} decimals for ${symbol}.` : " For synthetic trades you can enter the actual P/L from your Deriv statement when closing."}</p>
    </>
  );
}
