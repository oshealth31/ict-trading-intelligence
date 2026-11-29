import clsx from "clsx";
import type { ReactNode } from "react";
import { PROVENANCE, type Provenance } from "@ict/core";

export function Card({ title, action, children, className, padded = true }: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section className={clsx("rounded-xl border border-line bg-navy-900/80", className)}>
      {(title || action) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="text-[13px] font-semibold tracking-wide text-ink">{title}</h2>
          {action}
        </header>
      )}
      <div className={clsx(padded && "p-4")}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions}
    </div>
  );
}

type Tone = "neutral" | "bull" | "bear" | "gold" | "accent";

const TONES: Record<Tone, string> = {
  neutral: "border-line-strong bg-navy-800 text-muted",
  bull: "border-bull/30 bg-bull-soft text-bull",
  bear: "border-bear/30 bg-bear-soft text-bear",
  gold: "border-gold/30 bg-gold-soft text-gold",
  accent: "border-accent/30 bg-accent-soft text-accent",
};

export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={clsx("inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium", TONES[tone], className)}>
      {children}
    </span>
  );
}

export function ProvenanceTag({ p }: { p: Provenance }) {
  const info = PROVENANCE[p];
  const tone: Tone = p === "live" ? "bull" : p === "demo" || p === "ai-estimate" ? "gold" : p === "unavailable" || p === "stale" ? "bear" : "neutral";
  return (
    <span title={info.description}>
      <Badge tone={tone} className="font-mono tracking-wide">{info.label}</Badge>
    </span>
  );
}

export function BiasPill({ bias }: { bias: "Bullish" | "Bearish" | "Neutral" }) {
  const tone: Tone = bias === "Bullish" ? "bull" : bias === "Bearish" ? "bear" : "neutral";
  return <Badge tone={tone}>{bias}</Badge>;
}

const STATUS_TONE: Record<string, Tone> = {
  "Waiting for setup": "neutral",
  "Potential setup": "accent",
  "Awaiting confirmation": "gold",
  "Confirmed setup": "bull",
  "Active trade": "accent",
  "Target reached": "bull",
  "Stop loss reached": "bear",
  "Setup invalidated": "bear",
  "No trade": "neutral",
  Monitoring: "gold",
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{status}</Badge>;
}

export function Change({ pct }: { pct: number }) {
  return (
    <span className={clsx("num text-[13px]", pct > 0 ? "text-bull" : pct < 0 ? "text-bear" : "text-muted")}>
      {pct > 0 ? "+" : ""}
      {pct.toFixed(2)}%
    </span>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "bull" | "bear" | "gold" }) {
  return (
    <div className="rounded-xl border border-line bg-navy-900/80 px-4 py-3">
      <div className="text-[11px] font-medium uppercase tracking-wider text-faint">{label}</div>
      <div className={clsx("mt-1 text-xl font-semibold", (typeof value !== "string" || /\d/.test(value)) && "num", tone === "bull" && "text-bull", tone === "bear" && "text-bear", tone === "gold" && "text-gold")}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}

export function StageNotice({ stage, children }: { stage: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-dashed border-line-strong bg-navy-800/50 px-3 py-2 text-xs text-muted">
      <Badge tone="accent">{stage}</Badge>
      <span>{children}</span>
    </div>
  );
}

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[13px]">
        <thead>
          <tr className="border-b border-line text-[11px] uppercase tracking-wider text-faint">
            {head.map((h, i) => (
              <th key={i} className="whitespace-nowrap px-3 py-2 font-medium first:pl-4 last:pr-4">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}

export function Td({ children, className }: { children: ReactNode; className?: string }) {
  return <td className={clsx("whitespace-nowrap px-3 py-2.5 first:pl-4 last:pr-4", className)}>{children}</td>;
}

export const NO_TRADE_MESSAGE = "NO TRADE — The required ICT conditions have not been confirmed.";
