"use client";

import Link from "next/link";
import { formatPrice } from "@ict/core";
import { demoEconomicEvents, demoForexQuotes, demoRiskProfile, demoSetups } from "@ict/demo-data";
import { SessionsCard } from "@/components/sessions-card";
import { SetupCard } from "@/components/setup-card";
import { Badge, BiasPill, Card, Change, PageHeader, ProvenanceTag, Stat, StatusBadge, Table, Td } from "@/components/ui";

const LIQUIDITY = [
  { pair: "EUR/USD", label: "Previous day high (BSL)", price: "1.08612", dist: "+17.0 pips" },
  { pair: "EUR/USD", label: "Asian low (SSL)", price: "1.08355", dist: "−8.7 pips" },
  { pair: "GBP/JPY", label: "Equal highs (BSL)", price: "192.850", dist: "+92.0 pips" },
  { pair: "USD/JPY", label: "Previous week low (SSL)", price: "150.920", dist: "−50.0 pips" },
];

export function ForexDashboard() {
  const setups = demoSetups.filter((s) => s.market === "forex");
  const bullish = demoForexQuotes.filter((q) => q.bias === "Bullish").length;
  const bearish = demoForexQuotes.filter((q) => q.bias === "Bearish").length;
  const sentiment = bullish > bearish ? "Leaning bullish" : bearish > bullish ? "Leaning bearish" : "Mixed";
  const active = setups.filter((s) => s.status !== "No trade");
  const r = demoRiskProfile;

  return (
    <>
      <PageHeader title="Forex dashboard" subtitle="What the market is doing, where liquidity sits, and which setups qualify." actions={<ProvenanceTag p="demo" />} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Market sentiment" value={sentiment} hint={`${bullish} bullish · ${bearish} bearish of 13`} tone={bullish > bearish ? "bull" : bearish > bullish ? "bear" : undefined} />
        <Stat label="Bullish opportunities" value={setups.filter((s) => s.direction === "BUY" && s.status !== "No trade").length} tone="bull" />
        <Stat label="Bearish opportunities" value={setups.filter((s) => s.direction === "SELL" && s.status !== "No trade").length} tone="bear" />
        <Stat label="Confirmed setups" value={setups.filter((s) => s.status === "Confirmed setup").length} hint="All conditions passed" />
        <Stat label="Today's P&L" value={`${r.todayPnL < 0 ? "−" : "+"}$${Math.abs(r.todayPnL)}`} hint={`${r.todayTrades} of ${r.maxTradesPerDay} trades used`} tone={r.todayPnL < 0 ? "bear" : "bull"} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Card title="Watchlist" action={<Link href="/live-market" className="text-xs text-accent">All pairs →</Link>} padded={false}>
            <Table head={["Pair", "Price", "Change", "HTF bias", "Zone"]}>
              {demoForexQuotes.slice(0, 8).map((q) => (
                <tr key={q.instrument}>
                  <Td className="font-medium">{q.instrument}</Td>
                  <Td className="num">{formatPrice(q.price, q.decimals)}</Td>
                  <Td><Change pct={q.changePct} /></Td>
                  <Td><BiasPill bias={q.bias} /></Td>
                  <Td className="text-muted">{q.premiumDiscount}</Td>
                </tr>
              ))}
            </Table>
          </Card>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-[13px] font-semibold">Active setups</h2>
              <Link href="/signals" className="text-xs text-accent">All signals →</Link>
            </div>
            <div className="space-y-3">{active.map((s) => <SetupCard key={s.id} s={s} compact />)}</div>
          </div>
        </div>

        <div className="space-y-4">
          <SessionsCard />
          <Card title="Key liquidity levels" padded={false}>
            <ul className="divide-y divide-line">
              {LIQUIDITY.map((l) => (
                <li key={l.label + l.pair} className="flex items-center gap-2 px-4 py-2 text-[13px]">
                  <span className="w-16 font-medium">{l.pair}</span>
                  <span className="flex-1 text-muted">{l.label}</span>
                  <span className="num">{l.price}</span>
                  <span className="num w-20 text-right text-xs text-faint">{l.dist}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="News alerts" action={<Link href="/calendar" className="text-xs text-accent">Calendar →</Link>} padded={false}>
            <ul className="divide-y divide-line">
              {demoEconomicEvents.filter((e) => e.inMinutes > 0 && e.impact === "High").map((e) => (
                <li key={e.title} className="flex items-center gap-2 px-4 py-2 text-[13px]">
                  <Badge tone="bear">High</Badge>
                  <span className="w-9 font-medium">{e.currency}</span>
                  <span className="flex-1 truncate">{e.title}</span>
                  <span className="text-xs text-muted">in {e.inMinutes < 120 ? `${e.inMinutes} min` : `${Math.round(e.inMinutes / 60)} h`}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Recent recommendations" padded={false}>
            <ul className="divide-y divide-line">
              {setups.map((s) => (
                <li key={s.id} className="flex items-center gap-2 px-4 py-2 text-[13px]">
                  <span className="w-16 font-medium">{s.instrument}</span>
                  <span className="flex-1 truncate text-muted">{s.model}</span>
                  <StatusBadge status={s.status} />
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
