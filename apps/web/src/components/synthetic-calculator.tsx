"use client";

import clsx from "clsx";
import { useEffect, useState } from "react";
import type { DiscoveredInstrument } from "@ict/market-data";
import { api, type SyntheticSizeResponse } from "@/lib/api";
import { Badge } from "./ui";

const fmtMoney = (v: number, ccy: string) => `${v.toFixed(2)} ${ccy}`;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** Contract-based sizing for a synthetic index (Deriv Stage F). Analysis only. */
export function SyntheticCalculator({ live, onLogged }: { live: boolean; onLogged: (msg: string) => void }) {
  const [list, setList] = useState<DiscoveredInstrument[]>([]);
  const [symbol, setSymbol] = useState("R_75");
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [riskPct, setRiskPct] = useState("");
  const [res, setRes] = useState<SyntheticSizeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!live) return;
    api.instruments("deriv").then((r) => setList(r.instruments)).catch(() => undefined);
  }, [live]);

  if (!live) return <p className="text-[13px] text-muted">Synthetic contracts are sized from Deriv's own terms (multipliers, stake limits, commission and stop out), read live. Sign in with the API running to use this calculator; no demo numbers are shown.</p>;

  const inst = list.find((i) => i.apiSymbol === symbol);
  const d = inst?.decimals ?? 2;

  async function calc() {
    setError(null);
    setRes(null);
    const e = Number(entry), s = Number(stop);
    if (!(e > 0) || !(s > 0) || e === s) return setError("Enter an entry and a different stop price.");
    setBusy(true);
    try {
      setRes(await api.riskSizeSynthetic({ symbol, entry: e, stop: s, target: target ? Number(target) : null, riskPct: riskPct ? Number(riskPct) : undefined }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Calculation failed");
    } finally {
      setBusy(false);
    }
  }

  async function log() {
    const c = res?.sizing.chosen;
    if (!res || !c) return;
    try {
      await api.logSyntheticTrade({ symbol, direction: res.sizing.contractType === "MULTUP" ? "long" : "short", stake: c.stake, multiplier: c.multiplier, entry: Number(entry), stop: Number(stop), target: target ? Number(target) : null, commission: res.quote?.commission ?? c.commission });
      onLogged("Synthetic trade logged. Limits now include its risk.");
      setRes(null);
    } catch (e) {
      onLogged(e instanceof Error ? e.message : "Could not log the trade");
    }
  }

  const c = res?.sizing.chosen ?? null;
  const field = (label: string, value: string, tone?: string) => (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-faint">{label}</div>
      <div className={clsx("num text-[13px]", tone)}>{value}</div>
    </div>
  );

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <label className="col-span-2 block sm:col-span-1">
          <span className="text-[11px] uppercase tracking-wider text-faint">Index</span>
          <select value={symbol} onChange={(e) => { setSymbol(e.target.value); setRes(null); }} className="mt-1 w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none">
            {(list.length ? list : [{ apiSymbol: "R_75", name: "Volatility 75 Index" } as DiscoveredInstrument]).map((i) => <option key={i.apiSymbol} value={i.apiSymbol}>{i.name}</option>)}
          </select>
        </label>
        {[["Entry", entry, setEntry], ["Stop loss", stop, setStop], ["Target (optional)", target, setTarget], ["Risk % (optional)", riskPct, setRiskPct]].map(([label, value, set]) => (
          <label key={label as string} className="block">
            <span className="text-[11px] uppercase tracking-wider text-faint">{label as string}</span>
            <input value={value as string} onChange={(e) => (set as (v: string) => void)(e.target.value)} inputMode="decimal" className="num mt-1 w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none" />
          </label>
        ))}
        <div className="flex items-end"><button onClick={() => void calc()} disabled={busy} className="w-full rounded-md bg-accent py-2 text-xs font-medium text-white disabled:opacity-50">{busy ? "Asking Deriv…" : "Size contract"}</button></div>
      </div>
      {error && <p className="mt-3 text-xs text-bear">{error}</p>}
      {res && (
        <div className="mt-4 space-y-4">
          {c ? (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-line p-3 sm:grid-cols-3">
              <div className="col-span-2 sm:col-span-3 flex items-center gap-2">
                <Badge tone={res.sizing.contractType === "MULTUP" ? "bull" : "bear"}>{res.sizing.contractType === "MULTUP" ? "Multiplier Up" : "Multiplier Down"}</Badge>
                <span className="num text-lg font-semibold">×{c.multiplier}</span>
                <span className="text-xs text-muted">stake {fmtMoney(c.stake, res.currency)}</span>
              </div>
              {field("Stop-loss amount", fmtMoney(c.stopLossAmount, res.currency), "text-bear")}
              {field("Take-profit amount", c.takeProfitAmount === null ? "—" : fmtMoney(c.takeProfitAmount, res.currency), "text-bull")}
              {field("Commission", fmtMoney(res.quote?.commission ?? c.commission, res.currency))}
              {field("Worst case (full stake)", fmtMoney(c.worstCase, res.currency), "text-bear")}
              {field("Stop sits", `${pct(c.stopFraction)} of the way to stop out`)}
              {res.quote && field("Deriv stop price (at spot)", res.quote.stopLossPrice === null ? "—" : res.quote.stopLossPrice.toFixed(d))}
            </div>
          ) : (
            <div className="rounded-lg border border-line bg-navy-800 px-3 py-2 text-[13px] font-medium text-muted">No contract fits this stop and your risk. Treat it as no trade.</div>
          )}
          {res.quote && res.quote.stopDistance.deriv !== null && (
            <p className="text-[11px] text-faint">
              Checked with Deriv: its quote puts the stop {pct(res.quote.stopDistance.deriv)} from the price; the plan uses {pct(res.quote.stopDistance.plan)}.
            </p>
          )}
          {res.notes.map((n) => <p key={n} className="text-xs text-gold">{n}</p>)}
          <div className={clsx("rounded-lg border px-3 py-2 text-[13px] font-medium", res.evaluation.allowed ? "border-bull/30 bg-bull-soft text-bull" : "border-bear/30 bg-bear-soft text-bear")}>
            {res.evaluation.allowed ? "Within your risk rules." : "Blocked by your risk rules. The system will not recommend this trade."}
          </div>
          <ul className="space-y-1 text-xs">
            {res.evaluation.checks.map((k) => (
              <li key={k.id} className={clsx(k.result === "fail" ? "text-bear" : k.result === "warn" ? "text-gold" : "text-muted")}>
                {k.label}: {k.detail}
              </li>
            ))}
          </ul>
          <details className="text-xs text-muted">
            <summary className="cursor-pointer">Every multiplier Deriv offers on this index</summary>
            <ul className="mt-2 space-y-1">
              {res.sizing.options.map((o) => (
                <li key={o.multiplier} className={o.ok ? "text-muted" : "text-faint"}>
                  ×{o.multiplier}: stake {o.stake.toFixed(2)}, stop {pct(o.stopFraction)} of the way to stop out. {o.reason}
                </li>
              ))}
            </ul>
          </details>
          {res.evaluation.allowed && c && <button onClick={() => void log()} className="rounded-md border border-line px-3 py-1.5 text-xs text-accent">I placed this contract on Deriv myself: log it</button>}
        </div>
      )}
      <p className="mt-3 text-[11px] text-faint">
        Profit/loss = stake × multiplier × price change − commission, and a loss never exceeds the stake (Deriv's stop out). The stake is set so the loss at your stop equals your planned risk; on Boom/Crash and Jump the stop may sit at most halfway to the stop out, and your limits count the full stake. Analysis only: nothing is placed for you.
      </p>
    </>
  );
}
