"use client";

import clsx from "clsx";
import { demoBacktests, demoEquityCurve } from "@ict/demo-data";
import { useMarket } from "@/lib/market-context";
import { Card, PageHeader, ProvenanceTag, StageNotice, Table, Td } from "@/components/ui";

function EquityCurve({ points }: { points: number[] }) {
  const w = 600, h = 160;
  const min = Math.min(...points), max = Math.max(...points);
  const x = (i: number) => (i / (points.length - 1)) * w;
  const y = (v: number) => h - ((v - min) / (max - min || 1)) * (h - 10) - 5;
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p).toFixed(1)}`).join("");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-40 w-full" preserveAspectRatio="none" role="img" aria-label="Demo equity curve">
      <path d={`${d}L${w} ${h}L0 ${h}Z`} fill="#4d8dff" fillOpacity="0.08" />
      <path d={d} fill="none" stroke="#4d8dff" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      <text x={w / 2} y={h / 2} textAnchor="middle" fill="rgba(214,170,75,0.25)" fontSize="28" fontWeight="700">DEMO DATA</text>
    </svg>
  );
}

const Field = ({ label, value }: { label: string; value: string }) => (
  <label className="block">
    <span className="text-[11px] uppercase tracking-wider text-faint">{label}</span>
    <input disabled value={value} className="mt-1 w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] text-muted" />
  </label>
);

export default function BacktestingPage() {
  const { market } = useMarket();
  const rows = demoBacktests.filter((b) => b.market === market);
  return (
    <>
      <PageHeader
        title={market === "forex" ? "Backtesting" : "Synthetic backtesting"}
        subtitle={market === "forex" ? "Bar-by-bar replay with spread, commission and slippage. No look-ahead." : "Tested per instrument on tick data where spikes matter. Results never transfer between indices."}
        actions={<ProvenanceTag p="demo" />}
      />
      <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
        <Card title="Test configuration">
          <div className="space-y-3">
            <Field label="Strategy" value={market === "forex" ? "Silver Bullet" : "Displacement + FVG"} />
            <Field label="Instrument" value={market === "forex" ? "EUR/USD" : "Volatility 75 Index"} />
            <Field label="Period" value="2024-01-01 → 2026-10-31" />
            <Field label={market === "forex" ? "Spread / commission" : "Spread / costs"} value={market === "forex" ? "Historical bid/ask · $7 per lot" : "Historical spread per contract"} />
            <Field label="Slippage" value={market === "forex" ? "0.5 pip" : "Spike-aware, from ticks"} />
            <button disabled className="w-full rounded-md bg-navy-700 py-2 text-xs font-medium text-faint">Run backtest</button>
            <StageNotice stage={market === "forex" ? "Stage 9" : "Stage G"}>The backtest engine runs on real historical data.</StageNotice>
          </div>
        </Card>
        <div className="space-y-4">
          <Card title="Equity curve (demo)"><EquityCurve points={demoEquityCurve.points} /></Card>
          <Card title="Results by strategy and instrument" padded={false}>
            <Table head={["Strategy", "Instrument", "Trades", "Win %", "Profit factor", "Avg R", "Max DD", "Max losses in a row"]}>
              {rows.map((b) => (
                <tr key={b.strategy + b.instrument}>
                  <Td>{b.strategy}</Td>
                  <Td className="text-muted">{b.instrument}</Td>
                  <Td className="num">{b.trades}</Td>
                  <Td className="num">{b.winRate}%</Td>
                  <Td className={clsx("num", b.profitFactor >= 1 ? "text-bull" : "text-bear")}>{b.profitFactor.toFixed(2)}</Td>
                  <Td className={clsx("num", b.avgR >= 0 ? "text-bull" : "text-bear")}>{b.avgR.toFixed(2)}</Td>
                  <Td className="num">{b.maxDrawdownPct}%</Td>
                  <Td className="num">{b.maxConsecLosses}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
      </div>
    </>
  );
}
