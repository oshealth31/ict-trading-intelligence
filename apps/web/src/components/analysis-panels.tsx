"use client";

import clsx from "clsx";
import { useMemo, useState } from "react";
import { CheckCircle2, ChevronRight, CircleDashed, Clock, Crosshair, XCircle } from "lucide-react";
import { stateAt, type Analysis, type Detection, type MultiTimeframe } from "@ict/ict-engine";
import { formatPrice } from "@ict/core";
import { Badge, Card } from "./ui";
import { LAYER_LABEL, type Layer } from "@/lib/overlays";

const fmtTime = (t: number) => new Date(t * 1000).toLocaleString("en-GB", { timeZone: "Africa/Gaborone", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

const NAMES: Record<string, string> = {
  bos: "Break of structure",
  mss: "Market structure shift",
  cisd: "Change in state of delivery",
  displacement: "Displacement",
  fvg: "Fair value gap",
  bpr: "Balanced price range",
  "order-block": "Order block",
  breaker: "Breaker block",
  "equal-highs": "Equal highs",
  "equal-lows": "Equal lows",
  "liquidity-sweep": "Liquidity sweep",
  pdh: "Previous day high",
  pdl: "Previous day low",
  pwh: "Previous week high",
  pwl: "Previous week low",
  "asia-high": "Asian range high",
  "asia-low": "Asian range low",
  "swing-high": "Swing high",
  "swing-low": "Swing low",
};

const GROUPS: Record<string, string[]> = {
  Structure: ["bos", "mss", "cisd", "displacement"],
  Imbalances: ["fvg", "bpr"],
  "Order blocks": ["order-block", "breaker"],
  Liquidity: ["liquidity-sweep", "equal-highs", "equal-lows", "pdh", "pdl", "pwh", "pwl", "asia-high", "asia-low"],
  Swings: ["swing-high", "swing-low"],
};

export function LayerToggles({ layers, toggle }: { layers: Set<Layer>; toggle: (l: Layer) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {(Object.keys(LAYER_LABEL) as Layer[]).map((l) => (
        <button key={l} onClick={() => toggle(l)} className={clsx("rounded-md border px-2 py-0.5 text-[11px]", layers.has(l) ? "border-accent/40 bg-accent-soft text-ink" : "border-line text-faint")}>
          {LAYER_LABEL[l]}
        </button>
      ))}
    </div>
  );
}

export function EvidencePanel({ analysis, decimals, onFocus }: { analysis: Analysis; decimals: number; onFocus: (t: number) => void }) {
  const [group, setGroup] = useState<keyof typeof GROUPS>("Structure");
  const [open, setOpen] = useState<string | null>(null);
  const asOf = analysis.asOf ?? 0;
  const list = useMemo(() => analysis.detections.filter((d) => GROUPS[group]!.includes(d.concept)).slice(-40).reverse(), [analysis, group]);
  const price = (d: Detection) => (d.low === d.high ? formatPrice(d.low, decimals) : `${formatPrice(d.low, decimals)} – ${formatPrice(d.high, decimals)}`);

  return (
    <Card title="Detected concepts" action={<span className="text-[11px] text-faint">{analysis.detections.length} total · as of {analysis.asOf ? fmtTime(analysis.asOf) : "—"}</span>} padded={false}>
      <div className="flex flex-wrap gap-1 border-b border-line px-3 py-2">
        {(Object.keys(GROUPS) as Array<keyof typeof GROUPS>).map((g) => (
          <button key={g} onClick={() => setGroup(g)} className={clsx("rounded-full px-2.5 py-0.5 text-xs", g === group ? "bg-accent-soft text-ink" : "text-muted hover:text-ink")}>
            {g} <span className="text-faint">{analysis.detections.filter((d) => GROUPS[g]!.includes(d.concept)).length}</span>
          </button>
        ))}
      </div>
      <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
        {list.map((d) => {
          const state = stateAt(d, asOf);
          return (
            <li key={d.id}>
              <button onClick={() => setOpen(open === d.id ? null : d.id)} className="flex w-full items-center gap-2 px-4 py-2 text-left text-[13px]">
                <ChevronRight className={clsx("h-4 w-4 shrink-0 text-faint transition-transform", open === d.id && "rotate-90")} />
                {d.direction && <span className={clsx("h-2 w-2 shrink-0 rounded-full", d.direction === "bullish" ? "bg-bull" : "bg-bear")} />}
                <span className="min-w-0 flex-1 truncate">{NAMES[d.concept] ?? d.concept}</span>
                <span className="num hidden text-xs text-muted sm:inline">{price(d)}</span>
                {state && <Badge>{state}</Badge>}
              </button>
              {open === d.id && (
                <div className="space-y-2 px-10 pb-3 text-xs text-muted">
                  <p className="text-ink">{d.explanation}</p>
                  <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[110px_1fr]">
                    <dt className="text-faint">Rule</dt>
                    <dd>{d.evidence.rule}</dd>
                    <dt className="text-faint">Thresholds</dt>
                    <dd className="num">{Object.entries(d.evidence.params).map(([k, v]) => `${k}=${v}`).join(", ") || "—"}</dd>
                    {d.evidence.measured && (
                      <>
                        <dt className="text-faint">Measured</dt>
                        <dd className="num">{Object.entries(d.evidence.measured).map(([k, v]) => `${k}=${Number(v.toFixed(6))}`).join(", ")}</dd>
                      </>
                    )}
                    <dt className="text-faint">Bars used</dt>
                    <dd className="num">{d.evidence.bars.map(fmtTime).join(" · ")}</dd>
                    <dt className="text-faint">Confirmed</dt>
                    <dd>{fmtTime(d.confirmedAt)} (close of that bar)</dd>
                    <dt className="text-faint">History</dt>
                    <dd>{d.states.map((s) => `${s.state} ${fmtTime(s.at)}`).join(" → ")}</dd>
                  </dl>
                  <button onClick={() => onFocus(d.formedAt)} className="inline-flex items-center gap-1 text-accent">
                    <Crosshair className="h-3.5 w-3.5" /> Show on chart
                  </button>
                </div>
              )}
            </li>
          );
        })}
        {list.length === 0 && <li className="px-4 py-6 text-center text-xs text-faint">None detected in this range.</li>}
      </ul>
    </Card>
  );
}

export function StructureSummary({ analysis, decimals }: { analysis: Analysis; decimals: number }) {
  const r = analysis.dealingRange;
  const t = analysis.liquidityTargets;
  return (
    <Card title={`${analysis.timeframe} structure`}>
      <dl className="space-y-2 text-[13px]">
        <div className="flex justify-between gap-2"><dt className="text-muted">Trend</dt><dd>{analysis.trend ? <Badge tone={analysis.trend === "bullish" ? "bull" : "bear"}>{analysis.trend}</Badge> : <Badge>none yet</Badge>}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-muted">Last break</dt><dd className="text-right">{analysis.lastStructure ? `${analysis.lastStructure.concept.toUpperCase()} ${analysis.lastStructure.direction} · ${fmtTime(analysis.lastStructure.confirmedAt)}` : "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-muted">Dealing range</dt><dd className="num">{r ? `${formatPrice(r.low, decimals)} – ${formatPrice(r.high, decimals)}` : "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-muted">Price is in</dt><dd>{r ? (r.outside ? <Badge tone="gold">{r.outside} the range</Badge> : <Badge tone={r.zone === "premium" ? "bear" : r.zone === "discount" ? "bull" : "neutral"}>{r.zone} · {Math.round(r.position * 100)}%</Badge>) : "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-muted">OTE ({r?.ote.for ?? "—"})</dt><dd className="num">{r ? `${formatPrice(r.ote.low, decimals)} – ${formatPrice(r.ote.high, decimals)}` : "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-muted">Nearest BSL</dt><dd className="num text-bull">{t.above ? formatPrice(t.above.high, decimals) : "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-muted">Nearest SSL</dt><dd className="num text-bear">{t.below ? formatPrice(t.below.low, decimals) : "—"}</dd></div>
      </dl>
    </Card>
  );
}

const STEP_ICON = {
  pass: <CheckCircle2 className="h-4 w-4 text-bull" />,
  fail: <XCircle className="h-4 w-4 text-bear" />,
  info: <CircleDashed className="h-4 w-4 text-accent" />,
  later: <Clock className="h-4 w-4 text-faint" />,
};

export function MtfPanel({ mtf, decimals, note }: { mtf: MultiTimeframe; decimals: number; note?: string | null }) {
  const t = mtf.drawOnLiquidity.target;
  return (
    <Card title="Multi-timeframe (top-down)" action={<Badge tone={mtf.aligned ? "bull" : "neutral"}>{mtf.aligned ? "Aligned" : "Not aligned"}</Badge>} padded={false}>
      <div className="grid grid-cols-3 gap-2 border-b border-line p-3 text-center text-xs">
        <div><div className="text-faint">HTF bias</div><div className={clsx("mt-0.5 font-semibold", mtf.htfBias === "bullish" ? "text-bull" : mtf.htfBias === "bearish" ? "text-bear" : "text-muted")}>{mtf.htfBias}</div></div>
        <div><div className="text-faint">Intraday</div><div className={clsx("mt-0.5 font-semibold", mtf.intradayBias === "bullish" ? "text-bull" : mtf.intradayBias === "bearish" ? "text-bear" : "text-muted")}>{mtf.intradayBias}</div></div>
        <div><div className="text-faint">Agreement</div><div className="num mt-0.5 font-semibold">{mtf.alignmentScore}%</div></div>
      </div>
      <table className="w-full text-[12px]">
        <tbody className="divide-y divide-line">
          {mtf.views.map((v) => (
            <tr key={v.timeframe}>
              <td className="px-3 py-1.5 font-medium">{v.timeframe}</td>
              <td className="hidden px-2 py-1.5 text-muted sm:table-cell">{v.role}</td>
              <td className="px-2 py-1.5"><span className={v.bias === "bullish" ? "text-bull" : v.bias === "bearish" ? "text-bear" : "text-faint"}>{v.bias}</span></td>
              <td className="px-3 py-1.5 text-right text-muted">{v.zone ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="border-t border-line px-3 py-2 text-xs text-muted">
        <span className="text-faint">Draw on liquidity: </span>
        {t ? <span className="num text-ink">{formatPrice(mtf.htfBias === "bullish" ? t.high : t.low, decimals)} </span> : null}
        {mtf.drawOnLiquidity.reason}
      </div>
      <ol className="space-y-1.5 border-t border-line px-3 py-3">
        {mtf.steps.map((s) => (
          <li key={s.step} className="flex gap-2 text-xs">
            {STEP_ICON[s.status]}
            <div>
              <span className={s.status === "later" ? "text-faint" : "text-ink"}>{s.step}. {s.title}</span>
              <div className="text-muted">{s.detail}</div>
            </div>
          </li>
        ))}
      </ol>
      {note && <p className="border-t border-line px-3 py-2 text-[11px] text-faint">{note}</p>}
    </Card>
  );
}
