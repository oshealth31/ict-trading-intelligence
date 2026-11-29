"use client";

import clsx from "clsx";
import { useState } from "react";
import { demoSetups } from "@ict/demo-data";
import { useMarket } from "@/lib/market-context";
import { SetupCard } from "@/components/setup-card";
import { PageHeader, ProvenanceTag } from "@/components/ui";

export default function SignalsPage() {
  const { market, features } = useMarket();
  const [status, setStatus] = useState<string>("All");
  const setups = demoSetups.filter((s) => s.market === market && (status === "All" || s.status === status));

  return (
    <>
      <PageHeader
        title="ICT trading signals"
        subtitle={market === "forex" ? "Structured trade plans. A setup is only Confirmed when every model condition passes." : "Synthetic setups: Monitoring, Confirmed setup or No trade. Confirmation is not the same as a validated strategy."}
        actions={<ProvenanceTag p="demo" />}
      />
      <div className="mb-4 flex flex-wrap gap-1.5">
        {["All", ...features.statuses].map((s) => (
          <button key={s} onClick={() => setStatus(s)} className={clsx("rounded-full border px-3 py-1 text-xs", status === s ? "border-accent bg-accent-soft text-ink" : "border-line text-muted hover:text-ink")}>{s}</button>
        ))}
      </div>
      <div className="space-y-3">
        {setups.map((s) => <SetupCard key={s.id} s={s} />)}
        {setups.length === 0 && <p className="rounded-xl border border-line px-4 py-8 text-center text-[13px] text-muted">No setups with status “{status}”.</p>}
      </div>
    </>
  );
}
