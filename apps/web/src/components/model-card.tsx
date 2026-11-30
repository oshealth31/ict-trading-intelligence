"use client";

import clsx from "clsx";
import { useState } from "react";
import { CheckCircle2, ChevronDown, CircleDashed, Info, XCircle } from "lucide-react";
import { formatPrice } from "@ict/core";
import { NO_TRADE_MESSAGE, type ModelResult } from "@ict/ict-models";
import { Badge, StatusBadge } from "./ui";

const ICON = {
  pass: <CheckCircle2 className="h-4 w-4 shrink-0 text-bull" />,
  fail: <XCircle className="h-4 w-4 shrink-0 text-bear" />,
  pending: <CircleDashed className="h-4 w-4 shrink-0 text-gold" />,
};

const fmtTime = (t: number) => new Date(t * 1000).toLocaleString("en-GB", { timeZone: "Africa/Gaborone", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function Field({ label, value, tone }: { label: string; value: string | null; tone?: "bull" | "bear" }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-faint">{label}</div>
      <div className={clsx("num text-[13px]", tone === "bull" && "text-bull", tone === "bear" && "text-bear", !value && "text-faint")}>{value ?? "—"}</div>
    </div>
  );
}

export function ModelCard({
  r,
  instrument,
  decimals,
  demo,
  derivStatus,
}: {
  r: ModelResult & { risk?: unknown; validation?: { verdict: string; reason: string; trades: number } | null; role?: "recommend" | "evaluate-only"; recommendation?: { allowed: boolean; reason: string } };
  instrument: string;
  decimals: number;
  demo?: boolean;
  derivStatus?: string;
}) {
  // Synthetics: BUY/SELL only when the strategy is validated on this index and the setup is confirmed.
  const synthetic = derivStatus !== undefined;
  const recommended = !synthetic || !!r.recommendation?.allowed;
  const risk = r.risk as
    | {
        lots?: number;
        riskAmount?: number;
        riskPct?: number;
        note?: string;
        currency?: string;
        contract?: { type: "MULTUP" | "MULTDOWN"; multiplier: number; stake: number; stopLossAmount: number; takeProfitAmount: number | null; worstCase: number; commission: number };
        quote?: { commission: number } | null;
      }
    | undefined;
  const noTrade = r.status === "No trade";
  const [open, setOpen] = useState(!noTrade && r.status !== "Waiting for setup");
  const p = r.plan;
  const fp = (v: number) => formatPrice(v, decimals);
  return (
    <article className="rounded-xl border border-line bg-navy-900/80">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left">
        <span className="font-semibold">{r.modelName}</span>
        {r.role === "evaluate-only" && <Badge>Evaluated only</Badge>}
        {r.direction && !noTrade && (["Confirmed setup", "Active trade", "Target reached", "Stop loss reached"].includes(r.status) ? (
          recommended ? (
            <Badge tone={r.direction === "bullish" ? "bull" : "bear"}>{r.direction === "bullish" ? "BUY" : "SELL"}</Badge>
          ) : (
            <span className="text-xs text-faint">{r.direction} setup · study only</span>
          )
        ) : (
          <span className="text-xs text-faint">bias: {r.direction}</span>
        ))}
        <span className="text-xs text-muted">{instrument}</span>
        <span className="ml-auto flex items-center gap-2">
          <StatusBadge status={derivStatus ?? r.status} />
          <ChevronDown className={clsx("h-4 w-4 text-faint transition-transform", open && "rotate-180")} />
        </span>
      </button>
      {!demo && synthetic && r.recommendation && (
        <div className={clsx("-mt-1 px-4 pb-2 text-[11px]", r.recommendation.allowed ? "text-bull" : "text-faint")}>{r.recommendation.reason}</div>
      )}
      {!demo && !synthetic && (
        <div className="-mt-1 px-4 pb-2 text-[11px]" title={r.validation?.reason ?? "Run a backtest on this instrument to measure the model."}>
          {r.statisticallyValidated ? (
            <span className="text-bull">Validated by backtest on this instrument ({r.validation?.trades} trades) · past results only</span>
          ) : r.validation ? (
            <span className="text-faint">Backtest on this instrument: {r.validation.verdict === "insufficient" ? "too few trades" : r.validation.verdict === "negative" ? "no edge found" : "inconclusive"} · setup confirmed ≠ strategy validated</span>
          ) : (
            <span className="text-faint">Not backtested on this instrument · setup confirmed ≠ strategy validated</span>
          )}
        </div>
      )}
      {noTrade && <div className="mx-4 mb-3 rounded-lg border border-line bg-navy-800 px-3 py-2 text-[13px] font-medium text-muted">{NO_TRADE_MESSAGE}</div>}
      {open && (
        <div className="space-y-4 border-t border-line px-4 py-4">
          {p && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Field label="Entry zone" value={`${fp(p.entry.low)} – ${fp(p.entry.high)}`} />
              <Field label={`Refined (${p.entry.source})`} value={fp(p.entry.refined)} />
              <Field label="Stop loss" value={fp(p.stop)} tone="bear" />
              <Field label="Risk : reward (TP1)" value={p.rr !== null ? `1 : ${p.rr}` : null} />
              {p.targets.map((t, i) => (
                <Field key={i} label={`TP${i + 1} · ${t.label}`} value={fp(t.price)} tone="bull" />
              ))}
              {risk?.lots !== undefined && <Field label="Position size (your rules)" value={`${risk.lots.toFixed(2)} lots · ${risk.riskPct}%`} />}
              {risk?.contract && (
                <Field
                  label="Contract (your rules)"
                  value={`Multiplier ${risk.contract.type === "MULTUP" ? "Up" : "Down"} ×${risk.contract.multiplier} · stake ${risk.contract.stake.toFixed(2)} · stop-loss ${risk.contract.stopLossAmount.toFixed(2)}${risk.contract.takeProfitAmount !== null ? ` · take-profit ${risk.contract.takeProfitAmount.toFixed(2)}` : ""} · worst case ${risk.contract.worstCase.toFixed(2)} ${risk.currency ?? ""}${risk.quote ? " · priced by Deriv" : ""}`}
                />
              )}
              {risk?.note && <Field label={synthetic ? "Contract size" : "Position size"} value={risk.note} />}
            </div>
          )}
          <div>
            <div className="mb-2 text-[11px] uppercase tracking-wider text-faint">Conditions</div>
            <ul className="space-y-1.5">
              {r.conditions.map((c) => (
                <li key={c.id} className="flex items-start gap-2 text-[13px]">
                  {c.required ? ICON[c.result] : <Info className="h-4 w-4 shrink-0 text-faint" />}
                  <div>
                    <div className={c.required ? "" : "text-muted"}>
                      {c.label}
                      {!c.required && <span className="text-faint"> (context)</span>}
                    </div>
                    <div className="text-xs text-muted">{c.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>Invalidation: {r.invalidation}</span>
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <span>Entry {r.entryTimeframe} · confirm {r.confirmationTimeframe}</span>
              {r.confirmedAt && <span>Confirmed {fmtTime(r.confirmedAt)}</span>}
              <Badge tone={r.statisticallyValidated ? "bull" : "gold"}>{r.statisticallyValidated ? "Validated by backtest" : r.validation ? "Not validated" : "Not yet backtested"}</Badge>
              {demo && <Badge tone="gold">DEMO DATA</Badge>}
            </span>
          </div>
          {r.notes.length > 0 && <p className="text-xs text-faint">{r.notes.join(" ")}</p>}
        </div>
      )}
    </article>
  );
}
