"use client";

import clsx from "clsx";
import type { Stats } from "@ict/backtest";
import { Badge } from "./ui";
import type { Verdict } from "@/lib/api";

export const r = (v: number | null | undefined, signed = true) => (v === null || v === undefined ? "—" : `${signed && v > 0 ? "+" : ""}${v.toFixed(2)}R`);
export const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);

export function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "bull" | "bear" }) {
  return (
    <div className="rounded-lg border border-line bg-navy-900/60 px-3 py-2.5">
      <div className="text-[11px] uppercase tracking-wider text-faint">{label}</div>
      <div className={clsx("num mt-0.5 text-lg font-semibold", tone === "bull" && "text-bull", tone === "bear" && "text-bear")}>{value}</div>
      {hint && <div className="text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

export function StatTiles({ s }: { s: Stats }) {
  const tone = (v: number | null) => (v === null ? undefined : v > 0 ? "bull" : v < 0 ? "bear" : undefined);
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
      <Tile label="Closed trades" value={String(s.trades)} hint={`${s.wins} won · ${s.losses} lost`} />
      <Tile label="Win rate" value={pct(s.winRate)} />
      <Tile label="Expectancy" value={r(s.expectancyR)} tone={tone(s.expectancyR)} hint={s.expectancyCi95 ? `95% CI ${r(s.expectancyCi95[0])} to ${r(s.expectancyCi95[1])}` : "per trade"} />
      <Tile label="Total" value={r(s.totalR)} tone={tone(s.totalR)} />
      <Tile label="Profit factor" value={s.profitFactor === null ? "—" : s.profitFactor.toFixed(2)} />
      <Tile label="Max drawdown" value={s.maxDrawdownR ? `−${s.maxDrawdownR.toFixed(2)}R` : "0R"} hint={`${s.maxConsecutiveLosses} loss${s.maxConsecutiveLosses === 1 ? "" : "es"} in a row`} />
    </div>
  );
}

export function BreakdownTable({ rows, label }: { rows: Array<{ key: string; stats: Stats }>; label: string }) {
  if (!rows.length) return <p className="text-[13px] text-muted">No closed trades yet.</p>;
  return (
    <table className="w-full text-[13px]">
      <thead>
        <tr className="text-left text-[11px] uppercase tracking-wider text-faint">
          <th className="py-1 font-medium">{label}</th>
          <th className="py-1 text-right font-medium">Trades</th>
          <th className="py-1 text-right font-medium">Win</th>
          <th className="py-1 text-right font-medium">Avg</th>
          <th className="py-1 text-right font-medium">Total</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((x) => (
          <tr key={x.key} className="border-t border-line/60">
            <td className="py-1.5 pr-2">{x.key}</td>
            <td className="num py-1.5 pl-2 text-right">{x.stats.trades}</td>
            <td className="num py-1.5 pl-2 text-right text-muted">{pct(x.stats.winRate)}</td>
            <td className={clsx("num py-1.5 pl-2 text-right", (x.stats.expectancyR ?? 0) > 0 ? "text-bull" : (x.stats.expectancyR ?? 0) < 0 ? "text-bear" : "")}>{r(x.stats.expectancyR)}</td>
            <td className="num py-1.5 pl-2 text-right text-muted">{r(x.stats.totalR)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const VERDICT: Record<Verdict, { label: string; tone: "bull" | "gold" | "bear" | "neutral" }> = {
  validated: { label: "Validated on this data", tone: "bull" },
  inconclusive: { label: "Inconclusive", tone: "gold" },
  negative: { label: "No edge", tone: "bear" },
  insufficient: { label: "Too few trades", tone: "neutral" },
};

export function VerdictBadge({ v }: { v: Verdict }) {
  return <Badge tone={VERDICT[v].tone}>{VERDICT[v].label}</Badge>;
}

/** Equity curve in R from real results. */
export function EquityCurve({ points }: { points: Array<{ time: number; equityR: number }> }) {
  if (points.length < 2) return <p className="py-8 text-center text-[13px] text-muted">The equity curve needs at least two closed trades.</p>;
  const w = 600;
  const h = 170;
  const values = [0, ...points.map((p) => p.equityR)];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const x = (i: number) => (i / (values.length - 1)) * w;
  const y = (v: number) => h - ((v - min) / (max - min || 1)) * (h - 16) - 8;
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  const last = values.at(-1)!;
  const color = last >= 0 ? "#34b67a" : "#e2555a";
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-44 w-full" preserveAspectRatio="none" role="img" aria-label={`Equity curve ending at ${last.toFixed(2)}R`}>
      <line x1="0" x2={w} y1={y(0)} y2={y(0)} stroke="#222c42" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      <path d={`${d}L${w} ${y(0)}L0 ${y(0)}Z`} fill={color} fillOpacity="0.08" />
      <path d={d} fill="none" stroke={color} strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
