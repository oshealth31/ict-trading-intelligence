"use client";

import { useState } from "react";
import { formatPrice } from "@ict/core";
import { useMarket } from "@/lib/market-context";
import { instrumentsFor } from "@/lib/demo-view";
import { Badge, BiasPill, Card, Change, PageHeader, ProvenanceTag, Table, Td } from "@/components/ui";

export default function LiveMarketPage() {
  const { market } = useMarket();
  const [q, setQ] = useState("");
  const rows = instrumentsFor(market).filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <PageHeader
        title="Live market"
        subtitle={market === "forex" ? "13 Forex pairs. Prices will stream from Deriv in Stage 3." : "Synthetic indices. The live list is discovered from the Deriv API in Stage A."}
      />
      <div className="mb-4 grid gap-3 md:grid-cols-3">
        <Card>
          <div className="text-[11px] uppercase tracking-wider text-faint">Provider</div>
          <div className="mt-1 flex items-center gap-2 text-[13px]">Deriv public market data <Badge tone="bear">Not connected</Badge></div>
        </Card>
        <Card>
          <div className="text-[11px] uppercase tracking-wider text-faint">Last update</div>
          <div className="mt-1 text-[13px] text-muted">None. No live prices are shown until a feed connects.</div>
        </Card>
        <Card>
          <div className="text-[11px] uppercase tracking-wider text-faint">Data on this page</div>
          <div className="mt-1"><ProvenanceTag p="demo" /></div>
        </Card>
      </div>
      <Card
        title={market === "forex" ? "Currency pairs" : "Synthetic indices"}
        action={<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" className="w-40 rounded-md border border-line bg-navy-950 px-2 py-1 text-xs outline-none placeholder:text-faint" />}
        padded={false}
      >
        <Table head={["Instrument", "Price", "Change", "Bias", market === "forex" ? "Premium / discount" : "Family", "Source"]}>
          {rows.map((r) => (
            <tr key={r.name}>
              <Td className="font-medium">{r.name}</Td>
              <Td className="num">{formatPrice(r.price, r.decimals)}</Td>
              <Td><Change pct={r.changePct} /></Td>
              <Td><BiasPill bias={r.bias} /></Td>
              <Td className="text-muted">{r.group}</Td>
              <Td><ProvenanceTag p="demo" /></Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
