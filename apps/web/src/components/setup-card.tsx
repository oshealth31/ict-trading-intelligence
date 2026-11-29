"use client";

import clsx from "clsx";
import { useState } from "react";
import { CheckCircle2, ChevronDown, CircleDashed, XCircle } from "lucide-react";
import type { DemoSetup } from "@ict/demo-data";
import { Badge, BiasPill, NO_TRADE_MESSAGE, ProvenanceTag, StatusBadge } from "./ui";

const ICON = {
  pass: <CheckCircle2 className="h-4 w-4 text-bull" />,
  fail: <XCircle className="h-4 w-4 text-bear" />,
  pending: <CircleDashed className="h-4 w-4 text-gold" />,
};

function Field({ label, value, tone }: { label: string; value: string | null; tone?: "bull" | "bear" }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-faint">{label}</div>
      <div className={clsx("num text-[13px]", tone === "bull" && "text-bull", tone === "bear" && "text-bear", !value && "text-faint")}>{value ?? "—"}</div>
    </div>
  );
}

export function SetupCard({ s, compact = false }: { s: DemoSetup; compact?: boolean }) {
  const [open, setOpen] = useState(!compact && s.status !== "No trade");
  const noTrade = s.status === "No trade";
  return (
    <article className="rounded-xl border border-line bg-navy-900/80">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left">
        <span className="font-semibold">{s.instrument}</span>
        {s.direction && <Badge tone={s.direction === "BUY" ? "bull" : "bear"}>{s.direction}</Badge>}
        <span className="text-xs text-muted">{s.model}</span>
        <span className="ml-auto flex items-center gap-2">
          <StatusBadge status={s.status} />
          <ChevronDown className={clsx("h-4 w-4 text-faint transition-transform", open && "rotate-180")} />
        </span>
      </button>
      {noTrade && <div className="mx-4 mb-3 rounded-lg border border-line bg-navy-800 px-3 py-2 text-[13px] font-medium text-muted">{NO_TRADE_MESSAGE}</div>}
      {open && (
        <div className="space-y-4 border-t border-line px-4 py-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="Entry zone" value={s.entry} />
            <Field label="Stop loss" value={s.stop} tone="bear" />
            <Field label="Targets" value={s.targets.length ? s.targets.join(" · ") : null} tone="bull" />
            <Field label="Risk : reward" value={s.rr ? `1 : ${s.rr}` : null} />
            <Field label="HTF bias" value={s.htfBias} />
            <Field label="Timeframes" value={s.timeframe} />
            <Field label={s.market === "forex" ? "Session" : "Market"} value={s.market === "forex" ? s.session : "Synthetic (no sessions)"} />
            <Field label="Updated" value={`${s.updatedMinutesAgo} min ago`} />
          </div>
          <div>
            <div className="mb-2 text-[11px] uppercase tracking-wider text-faint">Model conditions</div>
            <ul className="space-y-1.5">
              {s.conditions.map((c) => (
                <li key={c.label} className="flex items-start gap-2 text-[13px]">
                  {ICON[c.result]}
                  <div>
                    <div>{c.label}</div>
                    <div className="text-xs text-muted">Evidence: {c.evidence}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          {(s.reasonsFor.length > 0 || s.reasonsAgainst.length > 0) && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-[11px] uppercase tracking-wider text-bull">For</div>
                <ul className="list-disc space-y-0.5 pl-4 text-[13px] text-muted">{s.reasonsFor.map((r) => <li key={r}>{r}</li>)}</ul>
              </div>
              <div>
                <div className="mb-1 text-[11px] uppercase tracking-wider text-bear">Against</div>
                <ul className="list-disc space-y-0.5 pl-4 text-[13px] text-muted">{s.reasonsAgainst.map((r) => <li key={r}>{r}</li>)}</ul>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>Invalidation: {s.invalidation}</span>
            <span className="ml-auto flex items-center gap-2">
              <BiasPill bias={s.htfBias} />
              {s.market === "deriv" && (
                <Badge tone={s.statisticallyValidated ? "bull" : "gold"}>
                  {s.statisticallyValidated ? "Strategy validated on this instrument" : "Setup confirmed ≠ strategy validated"}
                </Badge>
              )}
              <ProvenanceTag p="demo" />
            </span>
          </div>
        </div>
      )}
    </article>
  );
}
