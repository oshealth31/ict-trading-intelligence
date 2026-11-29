import type { Analysis } from "./analyze";
import type { Detection, Direction } from "./types";

export type Bias = "bullish" | "bearish" | "neutral";

export interface TimeframeView {
  timeframe: string;
  role: string;
  bias: Bias;
  zone: "premium" | "discount" | "equilibrium" | "above range" | "below range" | null;
  lastStructure: { concept: string; direction: Direction | null; at: number } | null;
  reason: string;
}

export interface TopDownStep {
  step: number;
  title: string;
  status: "pass" | "fail" | "info" | "later";
  detail: string;
}

export interface MultiTimeframe {
  views: TimeframeView[];
  htfBias: Bias;
  intradayBias: Bias;
  aligned: boolean;
  /** 0–100: how strongly the weighted timeframes agree. */
  alignmentScore: number;
  drawOnLiquidity: { target: Detection | null; timeframe: string | null; reason: string };
  steps: TopDownStep[];
}

const ROLE: Record<string, string> = {
  M: "Institutional context",
  W: "Major bias and liquidity",
  D: "Daily structure and dealing range",
  "4H": "Intermediate structure",
  "1H": "Intraday bias",
  "30M": "Setup context",
  "15M": "Setup identification",
  "5M": "Entry confirmation",
  "1M": "Precision entry",
};
const HTF_WEIGHT: Record<string, number> = { M: 1, W: 2, D: 3 };
const INTRADAY_WEIGHT: Record<string, number> = { "4H": 2, "1H": 2 };

function biasOf(a: Analysis): { bias: Bias; reason: string } {
  if (!a.trend || !a.lastStructure) return { bias: "neutral", reason: "No confirmed break of structure yet." };
  const s = a.lastStructure;
  return { bias: a.trend, reason: `Last ${s.concept.toUpperCase()} was ${s.direction} (close beyond ${s.low}).` };
}

function weighted(views: TimeframeView[], weights: Record<string, number>): { bias: Bias; score: number } {
  let sum = 0;
  let total = 0;
  for (const v of views) {
    const w = weights[v.timeframe];
    if (!w) continue;
    total += w;
    sum += v.bias === "bullish" ? w : v.bias === "bearish" ? -w : 0;
  }
  if (!total) return { bias: "neutral", score: 0 };
  const score = Math.round((Math.abs(sum) / total) * 100);
  return { bias: sum > 0 && score >= 50 ? "bullish" : sum < 0 && score >= 50 ? "bearish" : "neutral", score };
}

/**
 * Top-down view across timeframes, highest first. Bias per timeframe is the
 * direction of its last BOS/MSS. Higher-timeframe bias weights M:1, W:2,
 * D:3 and needs ≥ 50% agreement; otherwise it is neutral. Steps 5–10 of
 * the top-down process (sweep, MSS, entry, stop, targets, R:R) belong to
 * the trading models in Stage 5.
 */
export function multiTimeframe(analyses: Analysis[]): MultiTimeframe {
  const order = ["M", "W", "D", "4H", "1H", "30M", "15M", "5M", "1M"];
  const sorted = [...analyses].sort((a, b) => order.indexOf(a.timeframe) - order.indexOf(b.timeframe));
  const views: TimeframeView[] = sorted.map((a) => {
    const { bias, reason } = biasOf(a);
    return {
      timeframe: a.timeframe,
      role: ROLE[a.timeframe] ?? "",
      bias,
      zone: a.dealingRange ? (a.dealingRange.outside ? (`${a.dealingRange.outside} range` as const) : a.dealingRange.zone) : null,
      lastStructure: a.lastStructure ? { concept: a.lastStructure.concept, direction: a.lastStructure.direction, at: a.lastStructure.confirmedAt } : null,
      reason,
    };
  });

  const htf = weighted(views, HTF_WEIGHT);
  const intra = weighted(views, INTRADAY_WEIGHT);
  const aligned = htf.bias !== "neutral" && htf.bias === intra.bias;

  // Draw on liquidity: in the HTF bias direction, nearest untouched pool on the
  // highest timeframe that has one (Daily first, then 4H, then 1H).
  let target: Detection | null = null;
  let targetTf: string | null = null;
  let reason = "No higher-timeframe bias, so no draw on liquidity is assumed.";
  if (htf.bias !== "neutral") {
    for (const tf of ["D", "4H", "1H"]) {
      const a = sorted.find((x) => x.timeframe === tf);
      const t = a && (htf.bias === "bullish" ? a.liquidityTargets.above : a.liquidityTargets.below);
      if (t) {
        target = t;
        targetTf = tf;
        reason = `${htf.bias === "bullish" ? "Buy-side" : "Sell-side"} liquidity at ${htf.bias === "bullish" ? t.high : t.low} (${t.concept}, ${tf}) is the nearest untouched pool in the bias direction.`;
        break;
      }
    }
    if (!target) reason = `Bias is ${htf.bias} but no untouched pool was found in that direction.`;
  }

  const daily = sorted.find((a) => a.timeframe === "D");
  const dr = daily?.dealingRange ?? sorted.find((a) => a.dealingRange)?.dealingRange ?? null;
  const pdOk = dr && !dr.outside && htf.bias !== "neutral" && ((htf.bias === "bullish" && dr.zone === "discount") || (htf.bias === "bearish" && dr.zone === "premium"));

  const steps: TopDownStep[] = [
    { step: 1, title: "Higher-timeframe bias", status: htf.bias === "neutral" ? "fail" : "pass", detail: htf.bias === "neutral" ? `Monthly/Weekly/Daily do not agree enough (score ${htf.score}).` : `${htf.bias} with ${htf.score}% weighted agreement.` },
    { step: 2, title: "Liquidity targets", status: target ? "pass" : "fail", detail: reason },
    {
      step: 3,
      title: "Premium or discount",
      status: dr ? (pdOk ? "pass" : "fail") : "fail",
      detail: dr ? `Price is ${dr.outside ? `${dr.outside}` : `in ${dr.zone} of`} the ${daily?.dealingRange ? "Daily" : "available"} range.${htf.bias !== "neutral" ? (pdOk ? " Favourable for the bias." : ` Not favourable for ${htf.bias} entries.`) : ""}` : "No dealing range yet.",
    },
    { step: 4, title: "Dealing range", status: dr ? "info" : "fail", detail: dr ? `${dr.low}–${dr.high}, equilibrium ${dr.equilibrium}.` : "Needs a confirmed swing high and low." },
    { step: 5, title: "Price at a liquidity or PD-array level", status: "later", detail: "Evaluated by the trading models (Stage 5)." },
    { step: 6, title: "Liquidity sweep", status: "later", detail: "Evaluated by the trading models (Stage 5)." },
    { step: 7, title: "Displacement and MSS", status: "later", detail: "Evaluated by the trading models (Stage 5)." },
    { step: 8, title: "Entry (FVG, OB or OTE)", status: "later", detail: "Evaluated by the trading models (Stage 5)." },
    { step: 9, title: "Stop loss and targets", status: "later", detail: "Stage 5 and the risk engine (Stage 7)." },
    { step: 10, title: "Risk-to-reward", status: "later", detail: "Risk engine (Stage 7)." },
  ];

  return { views, htfBias: htf.bias, intradayBias: intra.bias, aligned, alignmentScore: htf.score, drawOnLiquidity: { target, timeframe: targetTf, reason }, steps };
}
