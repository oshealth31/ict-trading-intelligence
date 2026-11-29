"use client";

import { useMarket } from "@/lib/market-context";
import { ForexDashboard } from "./forex-dashboard";
import { DerivDashboard } from "./deriv-dashboard";

export default function DashboardPage() {
  const { market } = useMarket();
  return market === "forex" ? <ForexDashboard /> : <DerivDashboard />;
}
