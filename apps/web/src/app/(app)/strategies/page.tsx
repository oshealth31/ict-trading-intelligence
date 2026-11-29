"use client";

import { useMarket } from "@/lib/market-context";
import { MODELS } from "@ict/ict-models";
import { Badge, Card, PageHeader } from "@/components/ui";

interface Strategy {
  name: string;
  summary: string;
  conditions: string[];
  invalidation: string;
  stop?: string;
  targets?: string;
  compatibility?: string;
}

const FOREX: Strategy[] = MODELS.map((m) => ({
  name: m.name,
  summary: m.summary,
  conditions: m.conditions,
  invalidation: m.invalidation,
  stop: m.stopMethod,
  targets: m.targetMethod,
  compatibility: m.markets.includes("deriv") ? "Forex; runs on synthetics but not validated there" : "Forex only (needs New York sessions)",
}));

const DERIV: Strategy[] = [
  { name: "Liquidity Sweep + MSS", summary: "Chart-level sweep followed by a structure shift.", conditions: ["Swing level swept", "Close back inside", "MSS with displacement"], invalidation: "Close beyond the sweep extreme", compatibility: "Volatility, Step, Jump" },
  { name: "Displacement + FVG", summary: "Entry on the FVG left by a displacement candle.", conditions: ["Body ≥ k × ATR", "FVG left behind", "Return into the FVG"], invalidation: "Close through the FVG", compatibility: "Volatility, Jump" },
  { name: "FVG Continuation", summary: "Trend continuation from a fresh FVG in trend direction.", conditions: ["Trend structure", "Fresh FVG", "Retest of CE"], invalidation: "Structure break against the trend", compatibility: "Volatility, Step" },
  { name: "Order Block + MSS", summary: "Order block retest after a structure shift.", conditions: ["MSS", "OB identified", "Retest of OB"], invalidation: "Close through OB", compatibility: "Volatility" },
  { name: "Breaker Block Reversal", summary: "Failed order block that flips role after a sweep.", conditions: ["Sweep", "OB fails", "Retest of breaker"], invalidation: "Close back through breaker", compatibility: "Volatility, Step" },
  { name: "Premium and Discount Reversal", summary: "Reversal from the extremes of a dealing range.", conditions: ["Dealing range defined", "Price in premium/discount extreme", "Reversal structure"], invalidation: "Range extreme broken with a close", compatibility: "Step, Range Break" },
  { name: "Trend Continuation", summary: "Pullback entry in an established structure.", conditions: ["HTF and LTF aligned", "Pullback to structure", "Continuation candle"], invalidation: "Higher-low (or lower-high) broken", compatibility: "Volatility, Step" },
  { name: "Range Breakout and Retest", summary: "Close outside a range, then a retest of the boundary.", conditions: ["Range defined", "Breakout close", "Retest holds"], invalidation: "Close back inside the range (failed breakout)", compatibility: "Range Break, Step" },
  { name: "Boom/Crash price action", summary: "Structure and displacement around spikes, without predicting spike timing.", conditions: ["Post-spike structure", "Displacement in drift direction", "Spike buffer on stop"], invalidation: "New spike beyond the last swing", compatibility: "Boom and Crash only" },
];

export default function StrategiesPage() {
  const { market } = useMarket();
  const list = market === "forex" ? FOREX : DERIV;
  return (
    <>
      <PageHeader
        title="Strategy library"
        subtitle={market === "forex" ? "The seven ICT models exactly as the system evaluates them. Rules come straight from the model code." : "Nine synthetic strategies. The 2022 Model and Silver Bullet are evaluated only, and enabled per instrument where backtests support them."}
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.map((s) => (
          <Card key={s.name} title={s.name} action={<Badge tone="gold">Not yet backtested</Badge>}>
            <p className="text-[13px] text-muted">{s.summary}</p>
            <div className="mt-3 text-[11px] uppercase tracking-wider text-faint">Required conditions</div>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-[13px]">{s.conditions.map((c) => <li key={c}>{c}</li>)}</ol>
            <div className="mt-3 text-xs text-muted"><span className="text-faint">Invalidation: </span>{s.invalidation}</div>
            {s.stop && <div className="mt-1 text-xs text-muted"><span className="text-faint">Stop: </span>{s.stop}</div>}
            {s.targets && <div className="mt-1 text-xs text-muted"><span className="text-faint">Targets: </span>{s.targets}</div>}
            {s.compatibility && <div className="mt-1 text-xs text-muted"><span className="text-faint">Compatible with: </span>{s.compatibility}</div>}
          </Card>
        ))}
      </div>
    </>
  );
}
