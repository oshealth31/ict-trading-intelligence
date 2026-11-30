"use client";

import { useMarket } from "@/lib/market-context";
import { MODELS, SYNTHETIC_STRATEGIES } from "@ict/ict-models";
import { familyProfile, type DerivFamily } from "@ict/core";
import { Badge, Card, PageHeader } from "@/components/ui";

interface Strategy {
  name: string;
  summary: string;
  conditions: string[];
  invalidation: string;
  stop?: string;
  targets?: string;
  compatibility?: string;
  role?: "recommend" | "evaluate-only";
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

const FAMILY_LABEL = (f: string) => familyProfile(f as DerivFamily).label.replace(/ Indices$/, "");

/** Generated from the synthetic strategy code, so the library always matches what runs (Deriv Stage E). */
const DERIV: Strategy[] = SYNTHETIC_STRATEGIES.map((s) => ({
  name: s.model.name,
  summary: s.model.summary,
  conditions: s.model.conditions,
  invalidation: s.model.invalidation,
  stop: s.model.stopMethod,
  targets: s.model.targetMethod,
  compatibility: s.families === "all" ? "Every synthetic family" : `${s.families.map(FAMILY_LABEL).join(", ")}${s.excludedReason ? `. ${s.excludedReason}` : ""}`,
  role: s.role,
}));

export default function StrategiesPage() {
  const { market } = useMarket();
  const list = market === "forex" ? FOREX : DERIV;
  return (
    <>
      <PageHeader
        title="Strategy library"
        subtitle={
          market === "forex"
            ? "The seven ICT models exactly as the system evaluates them. Rules come straight from the model code."
            : "Nine synthetic strategies, from the strategy code. A strategy may recommend on an index only after its own backtest there validates it; the 2022 Model and Silver Bullet are evaluated only and never recommend. Stops on Boom/Crash and Jump carry a wide buffer for sudden moves."
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.map((s) => (
          <Card key={s.name} title={s.name} action={s.role === "evaluate-only" ? <Badge>Evaluated only</Badge> : s.role ? <Badge tone="gold">Needs validation per index</Badge> : <Badge tone="gold">Validated per instrument by backtest</Badge>}>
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
