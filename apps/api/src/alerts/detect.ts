import { atrSeries, type Analysis, type Bar, type Detection } from "@ict/ict-engine";
import type { ModelResult } from "@ict/ict-models";
import type { CalendarEvent, Impact } from "@ict/calendar";
import type { Severity } from "../db";

export const ALERT_KINDS = ["approaching-liquidity", "liquidity-sweep", "mss", "fvg", "setup-valid", "entry-zone", "setup-invalidated", "news"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_LABELS: Record<AlertKind, string> = {
  "approaching-liquidity": "Price approaching important liquidity",
  "liquidity-sweep": "Liquidity sweep",
  mss: "Market structure shift confirmed",
  fvg: "Valid fair value gap formed",
  "setup-valid": "Selected ICT setup becomes valid",
  "entry-zone": "Entry zone reached",
  "setup-invalidated": "Setup invalidated",
  news: "Major economic event approaching",
};

export interface AlertCandidate {
  kind: AlertKind;
  dedupeKey: string;
  severity: Severity;
  title: string;
  body: string;
  symbol: string | null;
  data: Record<string, unknown>;
}

const NOT_A_SIGNAL = "Analysis only: no order is placed.";

function fmt(v: number, decimals: number) {
  return v.toFixed(decimals);
}

function zone(d: Pick<Detection, "low" | "high">, decimals: number) {
  return d.low === d.high ? fmt(d.low, decimals) : `${fmt(d.low, decimals)}–${fmt(d.high, decimals)}`;
}

export interface AnalysisAlertInput {
  symbol: string;
  label: string;
  analysis: Analysis;
  bars: Bar[];
  /** Only detections confirmed on bars after this time are new. */
  since: number;
  kinds: Set<AlertKind>;
  /** "Approaching" = within this many ATRs of a liquidity level. */
  approachAtr: number;
  decimals: number;
}

/**
 * Turns new engine detections into alerts. Detections never repaint and carry
 * the bar that confirmed them, so "new" simply means confirmed after `since`.
 */
export function detectAnalysisAlerts(i: AnalysisAlertInput): AlertCandidate[] {
  const out: AlertCandidate[] = [];
  const tf = i.analysis.timeframe;
  const fresh = i.analysis.detections.filter((d) => d.confirmedAt > i.since);
  const base = { symbol: i.symbol };

  if (i.kinds.has("liquidity-sweep")) {
    for (const d of fresh.filter((x) => x.concept === "liquidity-sweep")) {
      out.push({
        ...base,
        kind: "liquidity-sweep",
        dedupeKey: `sweep:${i.symbol}:${d.id}`,
        severity: "warning",
        title: `${i.label} ${tf}: liquidity sweep at ${zone(d, i.decimals)}`,
        body: `${d.explanation} A sweep on its own is not a confirmed reversal: wait for a market structure shift.`,
        data: { detectionId: d.id, timeframe: tf, confirmedAt: d.confirmedAt },
      });
    }
  }

  if (i.kinds.has("mss")) {
    for (const d of fresh.filter((x) => x.concept === "mss")) {
      out.push({
        ...base,
        kind: "mss",
        dedupeKey: `mss:${i.symbol}:${d.id}`,
        severity: "important",
        title: `${i.label} ${tf}: ${d.direction ?? ""} market structure shift confirmed`.replace("  ", " "),
        body: `${d.explanation} Check the model conditions before treating this as a setup.`,
        data: { detectionId: d.id, timeframe: tf, confirmedAt: d.confirmedAt },
      });
    }
  }

  if (i.kinds.has("fvg")) {
    for (const d of fresh.filter((x) => x.concept === "fvg" && x.states.at(-1)?.state === "open")) {
      out.push({
        ...base,
        kind: "fvg",
        dedupeKey: `fvg:${i.symbol}:${d.id}`,
        severity: "info",
        title: `${i.label} ${tf}: ${d.direction} FVG formed ${zone(d, i.decimals)}`,
        body: `${d.explanation} A fair value gap is a zone of interest, not an entry signal.`,
        data: { detectionId: d.id, timeframe: tf, confirmedAt: d.confirmedAt },
      });
    }
  }

  if (i.kinds.has("approaching-liquidity") && i.bars.length) {
    const atr = atrSeries(i.bars, i.analysis.params.atrPeriod).at(-1);
    const close = i.bars.at(-1)!.close;
    if (atr && atr > 0) {
      for (const [side, t] of [["above", i.analysis.liquidityTargets.above], ["below", i.analysis.liquidityTargets.below]] as const) {
        if (!t) continue;
        const dist = side === "above" ? t.low - close : close - t.high;
        if (dist <= 0 || dist > i.approachAtr * atr) continue;
        out.push({
          ...base,
          kind: "approaching-liquidity",
          dedupeKey: `approach:${i.symbol}:${t.id}`,
          severity: "info",
          title: `${i.label}: price approaching ${t.concept.toUpperCase()} liquidity ${side} at ${zone(t, i.decimals)}`,
          body: `Last ${tf} close ${fmt(close, i.decimals)} is ${(dist / atr).toFixed(2)} ATR from untaken liquidity. Price may run it or reverse before it; nothing is predicted.`,
          data: { detectionId: t.id, timeframe: tf, close, distanceAtr: Number((dist / atr).toFixed(2)) },
        });
      }
    }
  }
  return out;
}

export interface SetupAlertInput {
  symbol: string;
  label: string;
  market: "forex" | "deriv";
  results: ModelResult[];
  /** Status last seen per model; a model missing here is reported only once seen twice. */
  previous: Map<string, string>;
  kinds: Set<AlertKind>;
  /** Selected model ids; empty = all. */
  models: string[];
  decimals: number;
}

export function detectSetupAlerts(i: SetupAlertInput): AlertCandidate[] {
  const out: AlertCandidate[] = [];
  for (const r0 of i.results) {
    const r = r0 as ModelResult & { recommendation?: { allowed: boolean; reason: string } };
    if (i.models.length && !i.models.includes(r.modelId)) continue;
    const prev = i.previous.get(r.modelId);
    if (prev === undefined || prev === r.status) continue;
    const blockedByRisk = r.status === "No trade" && r.conditions.some((c) => c.id === "risk" && c.result === "fail");
    const plan = r.plan;
    // On synthetics, BUY/SELL wording only when the strategy is validated on this index.
    const studyOnly = i.market === "deriv" && !r.recommendation?.allowed;
    const side = plan ? (studyOnly ? `${plan.direction} setup,` : plan.direction === "bullish" ? "BUY" : "SELL") : "";
    const planText = plan ? `${side} zone ${fmt(plan.entry.low, i.decimals)}–${fmt(plan.entry.high, i.decimals)}, stop ${fmt(plan.stop, i.decimals)}${plan.targets[0] ? `, TP1 ${fmt(plan.targets[0].price, i.decimals)}` : ""}${plan.rr ? ` (1:${plan.rr})` : ""}.` : "";
    const data = { modelId: r.modelId, setupKey: r.setupKey, status: r.status, asOf: r.asOf };

    if (r.status === "Confirmed setup" && i.kinds.has("setup-valid")) {
      out.push({
        kind: "setup-valid",
        dedupeKey: `setup:${i.symbol}:${r.setupKey}:confirmed`,
        severity: "important",
        symbol: i.symbol,
        title: `${i.label}: ${r.modelName} — confirmed setup`,
        body: `All required conditions are met. ${planText} ${studyOnly ? `Study only: ${r.recommendation?.reason ?? "not validated on this index."}` : r.statisticallyValidated ? "Validated on this instrument by its own backtest (past data only)." : "Not statistically validated yet."} ${NOT_A_SIGNAL}`,
        data,
      });
    } else if (blockedByRisk && (prev === "Awaiting confirmation" || prev === "Potential setup") && i.kinds.has("setup-valid")) {
      const why = r.conditions.find((c) => c.id === "risk")?.detail ?? "";
      out.push({ kind: "setup-valid", dedupeKey: `setup:${i.symbol}:${r.setupKey}:blocked`, severity: "warning", symbol: i.symbol, title: `${i.label}: ${r.modelName} — conditions met but blocked by your risk rules`, body: `NO TRADE. ${why}`, data });
    } else if (i.market === "forex" && r.status === "Active trade" && i.kinds.has("entry-zone")) {
      out.push({ kind: "entry-zone", dedupeKey: `setup:${i.symbol}:${r.setupKey}:active`, severity: "important", symbol: i.symbol, title: `${i.label}: ${r.modelName} — entry zone reached`, body: `Price traded into the planned entry zone. ${planText} ${NOT_A_SIGNAL}`, data });
    } else if (i.market === "forex" && r.status === "Setup invalidated" && i.kinds.has("setup-invalidated")) {
      const reason = r.lifecycle.state === "invalidated" ? r.lifecycle.reason : r.invalidation;
      out.push({ kind: "setup-invalidated", dedupeKey: `setup:${i.symbol}:${r.setupKey}:invalidated`, severity: "warning", symbol: i.symbol, title: `${i.label}: ${r.modelName} — setup invalidated`, body: `${reason} The setup no longer applies.`, data });
    }
  }
  return out;
}

const RANK: Record<Impact, number> = { high: 3, medium: 2, low: 1 };

export interface NewsAlertInput {
  events: CalendarEvent[];
  currencies: string[];
  now: number;
  leadMinutes: number;
  minImpact: Impact;
}

/** Events in the watched currencies starting within the lead time. Direction is never predicted. */
export function detectNewsAlerts(i: NewsAlertInput): AlertCandidate[] {
  return i.events
    .filter((e) => i.currencies.includes(e.currency) && RANK[e.impact] >= RANK[i.minImpact] && e.time > i.now && e.time - i.now <= i.leadMinutes * 60)
    .map((e) => {
      const mins = Math.max(1, Math.round((e.time - i.now) / 60));
      return {
        kind: "news" as const,
        dedupeKey: `news:${e.id}`,
        severity: (e.impact === "high" ? "important" : "warning") as Severity,
        symbol: null,
        title: `${e.currency} ${e.impact}-impact: ${e.title} ${e.timeKnown ? `in ${mins} min` : "today (no fixed time)"}`,
        body: `Spreads and volatility can jump around the release. The direction of the reaction cannot be known in advance. Source: ${e.source.name}.`,
        data: { eventId: e.id, time: e.time, currency: e.currency, impact: e.impact, sourceUrl: e.source.url },
      };
    });
}
