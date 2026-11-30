"use client";

import type { ReactNode } from "react";
import { DEFAULT_FOREX_WINDOWS } from "@ict/core";
import { Badge, Card, PageHeader, Table, Td } from "@/components/ui";
import { useDataMode } from "@/lib/data-mode";
import { AlertSettingsCard } from "@/components/alert-settings";
import { ChangePasswordCard } from "@/components/change-password";

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-center justify-between gap-4 border-b border-line py-2.5 text-[13px] last:border-0">
    <span className="text-muted">{label}</span>
    <span>{children}</span>
  </div>
);

export default function SettingsPage() {
  const { health, feed, user } = useDataMode();
  return (
    <>
      <PageHeader title="Settings" subtitle="Preferences, data providers and Forex session windows." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Account">
          <Row label="Signed in as">{user ? <>{user.email} <Badge tone="accent">Admin</Badge></> : <Badge>Not signed in</Badge>}</Row>
          <Row label="Display timezone">Africa/Gaborone</Row>
          <Row label="Account currency">USD</Row>
          <Row label="Mode"><Badge tone="gold">Analysis only — no order execution</Badge></Row>
          <Row label="Multi-user roles">Built, switched off</Row>
        </Card>
        {user && <ChangePasswordCard />}
        <Card title="Data providers & keys">
          <Row label="API server">{health ? <Badge tone="bull">Reachable</Badge> : <Badge tone="bear">Not reachable</Badge>}</Row>
          <Row label="Deriv public market data">{feed ? <Badge tone={feed.state === "connected" ? "bull" : feed.state === "unavailable" ? "bear" : "gold"}>{feed.state}</Badge> : "—"}</Row>
          {feed?.lastError && <Row label="Last feed error"><span className="text-xs text-muted">{feed.lastError}</span></Row>}
          <Row label="Storage">{health ? (health.storage === "postgres" ? "PostgreSQL" : "In memory (not persisted)") : "—"}</Row>
          <Row label="Claude API (AI analyst)">Optional · set ANTHROPIC_API_KEY</Row>
          <Row label="Economic calendar">Free official sources: Fed, ECB, BoE, BoJ, BLS, BEA</Row>
          <Row label="Key storage">Server environment variables, never in the browser</Row>
        </Card>
        <AlertSettingsCard />
        <Card title="Forex session & kill-zone windows" className="lg:col-span-2" padded={false}>
          <Table head={["Window", "Type", "Defined in", "Start", "End"]}>
            {DEFAULT_FOREX_WINDOWS.map((w) => (
              <tr key={w.id}>
                <Td>{w.label}</Td>
                <Td><Badge tone={w.kind === "killzone" ? "gold" : w.kind === "macro" ? "accent" : "neutral"}>{w.kind}</Badge></Td>
                <Td className="text-muted">{w.zone}</Td>
                <Td className="num">{w.start}</Td>
                <Td className="num">{w.end}</Td>
              </tr>
            ))}
          </Table>
          <p className="border-t border-line px-4 py-2 text-[11px] text-faint">Times are wall-clock in their home zone and converted per date, so daylight saving is automatic. Used in FOREX mode only; editing arrives with the ICT engine in Stage 4.</p>
        </Card>
      </div>
    </>
  );
}
