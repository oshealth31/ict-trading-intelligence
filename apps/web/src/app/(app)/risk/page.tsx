"use client";

import { demoRiskProfile } from "@ict/demo-data";
import { useMarket } from "@/lib/market-context";
import { Badge, Card, PageHeader, ProvenanceTag, StageNotice, Stat } from "@/components/ui";

function Meter({ label, used, limit, unit }: { label: string; used: number; limit: number; unit: string }) {
  const pct = Math.min(100, (used / limit) * 100);
  return (
    <div>
      <div className="flex justify-between text-[13px]"><span>{label}</span><span className="num text-muted">{used}{unit} / {limit}{unit}</span></div>
      <div className="mt-1.5 h-1.5 rounded-full bg-navy-700"><div className="h-1.5 rounded-full bg-gold" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

const Input = ({ label, value }: { label: string; value: string }) => (
  <label className="block">
    <span className="text-[11px] uppercase tracking-wider text-faint">{label}</span>
    <input disabled value={value} className="mt-1 w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] text-muted" />
  </label>
);

export default function RiskPage() {
  const { market } = useMarket();
  const r = demoRiskProfile;
  const dailyLossUsed = Math.max(0, -r.todayPnL);
  const dailyLimit = (r.balance * r.maxDailyLossPct) / 100;

  return (
    <>
      <PageHeader title="Risk management" subtitle={market === "forex" ? "Pip-based sizing from each pair's specification and your USD account." : "Contract-based sizing from each synthetic instrument's specification. Forex pip values are never used."} actions={<ProvenanceTag p="demo" />} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Account balance" value={`$${r.balance.toLocaleString()}`} hint={r.accountCurrency} />
        <Stat label="Risk per trade" value={`${r.riskPct}%`} hint={`$${((r.balance * r.riskPct) / 100).toFixed(2)}`} />
        <Stat label="Minimum R:R" value={`1 : ${r.minRR}`} />
        <Stat label="This week" value={`+$${r.weekPnL}`} tone="bull" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Today's limits">
          <div className="space-y-4">
            <Meter label="Daily loss" used={dailyLossUsed} limit={dailyLimit} unit="$" />
            <Meter label="Trades taken" used={r.todayTrades} limit={r.maxTradesPerDay} unit="" />
            <Meter label="Weekly loss" used={0} limit={(r.balance * r.maxWeeklyLossPct) / 100} unit="$" />
          </div>
          <div className="mt-4 text-[11px] uppercase tracking-wider text-faint">Protections</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {["Overtrading", "Revenge trading", "Oversized positions", "Correlated positions", ...(market === "forex" ? ["News windows"] : ["Spike / jump gaps"]), "Poor R:R"].map((p) => <Badge key={p} tone="accent">{p}</Badge>)}
          </div>
        </Card>
        <Card title="Position size calculator">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Instrument" value={market === "forex" ? "EUR/USD" : "Volatility 75 Index"} />
            <Input label="Risk %" value="0.5" />
            <Input label="Entry" value={market === "forex" ? "1.08480" : "41,200"} />
            <Input label="Stop loss" value={market === "forex" ? "1.08562" : "40,940"} />
          </div>
          <div className="mt-3 rounded-lg border border-dashed border-line-strong p-3 text-[13px] text-muted">
            {market === "forex"
              ? "Lots = (balance × risk %) ÷ (stop distance in pips × pip value per lot in USD)."
              : "Size = maximum monetary risk ÷ (stop distance × value per point for this contract), with a buffer for sudden moves."}
          </div>
          <div className="mt-3"><StageNotice stage={market === "forex" ? "Stage 7" : "Stage F"}>The calculator is switched off until it uses verified instrument specifications. No size is shown until then.</StageNotice></div>
        </Card>
      </div>
    </>
  );
}
