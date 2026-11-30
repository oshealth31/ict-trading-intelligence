"use client";

import { useMarket } from "@/lib/market-context";
import { useDataMode } from "@/lib/data-mode";
import { ForexDashboard } from "./forex-dashboard";
import { DerivDashboard } from "./deriv-dashboard";
import { LiveDashboard } from "./live-dashboard";

/**
 * Signed in with the API running: the unified live dashboard (Stage H).
 * Otherwise the clearly labelled demo views, one per market.
 */
export default function DashboardPage() {
  const { market } = useMarket();
  const { mode } = useDataMode();
  if (mode === "checking") return <p className="text-[13px] text-muted">Checking the connection…</p>;
  if (mode === "live") return <LiveDashboard />;
  return market === "forex" ? <ForexDashboard /> : <DerivDashboard />;
}
