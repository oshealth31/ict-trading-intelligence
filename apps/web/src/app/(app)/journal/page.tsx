"use client";

import clsx from "clsx";
import { demoJournal } from "@ict/demo-data";
import { useMarket } from "@/lib/market-context";
import { Badge, Card, PageHeader, ProvenanceTag, StageNotice, Stat, Table, Td } from "@/components/ui";

export default function JournalPage() {
  const { market } = useMarket();
  const entries = demoJournal.filter((e) => e.market === market);
  const all = demoJournal;
  const wins = all.filter((e) => e.rMultiple > 0).length;
  const plan = all.filter((e) => e.followedPlan).length;
  const netR = all.reduce((s, e) => s + e.rMultiple, 0);

  return (
    <>
      <PageHeader title="Trading journal" subtitle="Shared across Forex and Deriv. Showing entries for the selected market." actions={<ProvenanceTag p="demo" />} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Trades (both markets)" value={all.length} />
        <Stat label="Win rate" value={`${Math.round((wins / all.length) * 100)}%`} />
        <Stat label="Net R" value={`${netR >= 0 ? "+" : ""}${netR.toFixed(1)}R`} tone={netR >= 0 ? "bull" : "bear"} />
        <Stat label="Followed plan" value={`${Math.round((plan / all.length) * 100)}%`} hint="Discipline score" tone="gold" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_300px]">
        <Card title="Entries" action={<button disabled className="rounded-md border border-line px-2.5 py-1 text-xs text-faint">+ New entry</button>} padded={false}>
          <Table head={["Date", "Instrument", "Side", "Model", "Result", "Plan", "Emotion", "Mistake"]}>
            {entries.map((e) => (
              <tr key={e.date + e.instrument}>
                <Td className="text-muted">{e.date}</Td>
                <Td className="font-medium">{e.instrument}</Td>
                <Td><Badge tone={e.direction === "BUY" ? "bull" : "bear"}>{e.direction}</Badge></Td>
                <Td className="text-muted">{e.model}</Td>
                <Td className={clsx("num", e.rMultiple > 0 ? "text-bull" : "text-bear")}>{e.rMultiple > 0 ? "+" : ""}{e.rMultiple}R</Td>
                <Td>{e.followedPlan ? <Badge tone="bull">Yes</Badge> : <Badge tone="bear">No</Badge>}</Td>
                <Td className="text-muted">{e.emotion}</Td>
                <Td className="text-muted">{e.mistake ?? "—"}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <div className="space-y-4">
          <Card title="Discipline review">
            <ul className="space-y-2 text-[13px] text-muted">
              {all.filter((e) => e.mistake).map((e) => (
                <li key={e.date + e.instrument}>{e.instrument}: {e.mistake} ({e.rMultiple}R)</li>
              ))}
              <li>
                Trades that followed the plan: {all.filter((e) => e.followedPlan).reduce((s, e) => s + e.rMultiple, 0).toFixed(1)}R combined; trades that broke it:{" "}
                {all.filter((e) => !e.followedPlan).reduce((s, e) => s + e.rMultiple, 0).toFixed(1)}R.
              </li>
            </ul>
          </Card>
          <StageNotice stage="Stage 9">Saving entries and screenshots, and automated discipline analysis.</StageNotice>
        </div>
      </div>
    </>
  );
}
