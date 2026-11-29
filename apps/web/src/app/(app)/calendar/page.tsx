"use client";

import { CalendarOff } from "lucide-react";
import { demoEconomicEvents } from "@ict/demo-data";
import { useMarket } from "@/lib/market-context";
import { Badge, Card, PageHeader, ProvenanceTag, StageNotice, Table, Td } from "@/components/ui";

function when(min: number) {
  if (min < 0) return `${Math.round(-min / 60)} h ago`;
  if (min < 120) return `in ${min} min`;
  if (min < 1440) return `in ${Math.round(min / 60)} h`;
  return `in ${Math.round(min / 1440)} d`;
}

export default function CalendarPage() {
  const { market } = useMarket();

  if (market === "deriv") {
    return (
      <>
        <PageHeader title="Economic calendar" />
        <Card>
          <div className="grid place-items-center gap-2 py-10 text-center">
            <CalendarOff className="h-8 w-8 text-faint" />
            <div className="font-medium">Not applicable to synthetic indices</div>
            <p className="max-w-md text-[13px] text-muted">Deriv synthetic indices are generated independently of economic news, so the calendar and news blackout windows are switched off in DERIV SYNTHETIC mode.</p>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Economic calendar" subtitle="High-impact events and the windows in which no trades are recommended." actions={<ProvenanceTag p="demo" />} />
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <Card padded={false}>
          <Table head={["When", "Currency", "Event", "Impact", "Previous", "Forecast", "Actual"]}>
            {demoEconomicEvents.map((e) => (
              <tr key={e.title}>
                <Td className="text-muted">{when(e.inMinutes)}</Td>
                <Td className="font-medium">{e.currency}</Td>
                <Td>{e.title}</Td>
                <Td><Badge tone={e.impact === "High" ? "bear" : e.impact === "Medium" ? "gold" : "neutral"}>{e.impact}</Badge></Td>
                <Td className="num text-muted">{e.previous}</Td>
                <Td className="num text-muted">{e.forecast}</Td>
                <Td className="num">{e.actual ?? "—"}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <div className="space-y-4">
          <Card title="News blackout rules">
            <ul className="space-y-2 text-[13px]">
              <li className="flex justify-between"><span>High impact</span><span className="num text-muted">30 min before · 30 after</span></li>
              <li className="flex justify-between"><span>Medium impact</span><span className="num text-muted">10 min before · 10 after</span></li>
              <li className="flex justify-between"><span>Low impact</span><span className="text-muted">No restriction</span></li>
            </ul>
            <p className="mt-3 text-xs text-muted">The system does not predict news direction. It only avoids recommending trades in these windows.</p>
          </Card>
          <StageNotice stage="Stage 8">A licensed calendar provider is connected in Stage 8.</StageNotice>
        </div>
      </div>
    </>
  );
}
