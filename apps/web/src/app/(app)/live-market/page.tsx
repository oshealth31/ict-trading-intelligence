"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { familyProfile, formatPrice } from "@ict/core";
import type { DiscoveredInstrument, Tick } from "@ict/market-data";
import { useMarket } from "@/lib/market-context";
import { useDataMode } from "@/lib/data-mode";
import { api, openTickStream, type SyntheticCatalogue } from "@/lib/api";
import { instrumentsFor } from "@/lib/demo-view";
import { Badge, BiasPill, Card, Change, PageHeader, ProvenanceTag, Table, Td } from "@/components/ui";

const FRESH_MS = 60_000;

function LiveTable() {
  const { market } = useMarket();
  const { feed } = useDataMode();
  const [list, setList] = useState<DiscoveredInstrument[] | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [ticks, setTicks] = useState<Record<string, { tick: Tick; prev: number | null; receivedAt: number }>>({});
  const [, setClock] = useState(0);
  const first = useRef<Record<string, number>>({});

  useEffect(() => {
    let alive = true;
    setList(null);
    setError(null);
    setTicks({});
    first.current = {};
    api
      .instruments(market)
      .then((r) => {
        if (!alive) return;
        setList(r.instruments);
        setWarning(r.warning);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [market]);

  const visible = useMemo(() => (list ?? []).filter((i) => i.name.toLowerCase().includes(q.toLowerCase())), [list, q]);
  const streamKey = visible.slice(0, 20).map((i) => i.apiSymbol).join(",");

  useEffect(() => {
    if (!streamKey) return;
    return openTickStream(streamKey.split(","), (t) => {
      first.current[t.symbol] ??= t.quote;
      setTicks((m) => ({ ...m, [t.symbol]: { tick: t, prev: m[t.symbol]?.tick.quote ?? null, receivedAt: Date.now() } }));
    });
  }, [streamKey]);

  useEffect(() => {
    const t = setInterval(() => setClock((c) => c + 1), 5000);
    return () => clearInterval(t);
  }, []);

  if (error) return <Card><p className="text-[13px] text-bear">{error}</p></Card>;
  if (!list) return <Card><p className="text-[13px] text-muted">Loading instruments from Deriv…</p></Card>;

  return (
    <>
      {warning && <p className="mb-3 rounded-lg border border-gold/30 bg-gold-soft px-3 py-2 text-xs text-gold">{warning}</p>}
      <Card
        title={`${market === "forex" ? "Currency pairs" : "Synthetic indices"} · ${list.length} available`}
        action={<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" className="w-40 rounded-md border border-line bg-navy-950 px-2 py-1 text-xs outline-none placeholder:text-faint" />}
        padded={false}
      >
        <Table head={["Instrument", "Last price", "Since open of view", market === "forex" ? "Pair" : "Family", "Market", "Last tick", "Data"]}>
          {visible.map((i) => {
            const t = ticks[i.apiSymbol];
            const fresh = t && Date.now() - t.receivedAt < FRESH_MS;
            const base = first.current[i.apiSymbol];
            const chg = t && base ? ((t.tick.quote - base) / base) * 100 : null;
            const streamed = visible.indexOf(i) < 20;
            return (
              <tr key={i.apiSymbol}>
                <Td className="font-medium">{i.name}</Td>
                <Td className={t && t.prev !== null ? (t.tick.quote > t.prev ? "num text-bull" : t.tick.quote < t.prev ? "num text-bear" : "num") : "num text-faint"}>
                  {t ? formatPrice(t.tick.quote, i.decimals) : "—"}
                </Td>
                <Td>{chg !== null ? <Change pct={chg} /> : <span className="text-faint">—</span>}</Td>
                <Td className="text-muted">{i.forexSymbol ?? (i.family ? familyProfile(i.family).label : "—")}</Td>
                <Td>{i.isSuspended ? <Badge tone="bear">Suspended</Badge> : i.isOpen ? <Badge tone="bull">Open</Badge> : <Badge>Closed</Badge>}</Td>
                <Td className="num text-xs text-muted">{t ? new Date(t.tick.epoch * 1000).toLocaleTimeString("en-GB", { timeZone: "Africa/Gaborone" }) : streamed ? "waiting" : "filter to stream"}</Td>
                <Td>{t ? <ProvenanceTag p={fresh ? "live" : "stale"} /> : feed?.state === "connected" ? <Badge>No tick yet</Badge> : <ProvenanceTag p="unavailable" />}</Td>
              </tr>
            );
          })}
        </Table>
        <p className="border-t border-line px-4 py-2 text-[11px] text-faint">
          Ticks stream for the first 20 rows shown. Change is measured from the first tick received in this view, not from the daily open. Times in Africa/Gaborone.
        </p>
      </Card>
    </>
  );
}

const GAB = { timeZone: "Africa/Gaborone", dateStyle: "medium", timeStyle: "short" } as const;

function changeLine(c: NonNullable<SyntheticCatalogue["lastChange"]>["changes"]): string {
  const parts = [
    c.added.length && `added ${c.added.join(", ")}`,
    c.removed.length && `no longer listed ${c.removed.join(", ")}`,
    c.suspended.length && `suspended ${c.suspended.join(", ")}`,
    c.resumed.length && `resumed ${c.resumed.join(", ")}`,
  ].filter(Boolean);
  return parts.join("; ");
}

/** What the Deriv feed offers right now, grouped by family. */
function SyntheticCatalogueCard() {
  const [cat, setCat] = useState<SyntheticCatalogue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    api.catalogue().then(setCat).catch((e: Error) => setError(e.message));
  }, []);
  if (error) return <Card className="mb-4"><p className="text-[13px] text-bear">Catalogue unavailable: {error}</p></Card>;
  if (!cat) return null;
  return (
    <Card className="mb-4" title={`Synthetic catalogue · ${cat.total} indices in ${cat.families.length} families`} action={<ProvenanceTag p="live" />}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {cat.families.map((f) => (
          <button key={f.family} onClick={() => setOpen(open === f.family ? null : f.family)} className={`rounded-lg border px-3 py-2 text-left ${open === f.family ? "border-gold/50 bg-gold-soft" : "border-line bg-navy-950"}`}>
            <div className="text-[13px] font-medium">{f.label}</div>
            <div className="text-[11px] text-muted">
              {f.count} listed · {f.open} open{f.suspended ? ` · ${f.suspended} suspended` : ""}
            </div>
          </button>
        ))}
      </div>
      {open && (() => {
        const f = cat.families.find((x) => x.family === open)!;
        return (
          <div className="mt-3 rounded-lg border border-line p-3">
            <ul className="grid grid-cols-1 gap-1 text-[12px] sm:grid-cols-2">
              {f.instruments.map((i) => (
                <li key={i.apiSymbol} className="flex flex-col">
                  <span className="flex justify-between gap-2">
                    <span>{i.name}</span>
                    <span className="num text-faint">{i.apiSymbol} · {i.decimals} dp{i.isSuspended ? " · suspended" : i.openNow === false || !i.isOpen ? " · closed now" : ""}</span>
                  </span>
                  {i.hours && <span className="text-[11px] text-faint">{i.hours}</span>}
                </li>
              ))}
            </ul>
            {f.cautions.map((c) => <p key={c} className="mt-2 text-[11px] text-gold">{c}</p>)}
          </div>
        );
      })()}
      <div className="mt-3 space-y-1 text-[11px] text-faint">
        {cat.unclassified.length > 0 && <p className="text-gold">New, not yet profiled: {cat.unclassified.map((i) => i.name).join(", ")}. Shown, but analysed without family-specific rules.</p>}
        {cat.unlisted.length > 0 && <p>No longer offered (history kept): {cat.unlisted.map((i) => i.name).join(", ")}.</p>}
        {cat.lastChange && <p>Last change {new Date(cat.lastChange.at).toLocaleString("en-GB", GAB)}: {changeLine(cat.lastChange.changes)}.</p>}
        {cat.notOffered.length > 0 && <p>Not offered on this feed today: {cat.notOffered.join(", ")}.</p>}
        <p>Source: {cat.source}{cat.refreshedAt ? `, checked ${new Date(cat.refreshedAt).toLocaleString("en-GB", GAB)}` : ""}. The list refreshes every 6 hours; nothing is assumed beyond what the feed returns.</p>
      </div>
    </Card>
  );
}

function DemoTable() {
  const { market } = useMarket();
  const rows = instrumentsFor(market);
  return (
    <Card title={market === "forex" ? "Currency pairs" : "Synthetic indices"} padded={false}>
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
  );
}

function LiveMarket() {
  const { market } = useMarket();
  return (
    <>
      {market === "deriv" && <SyntheticCatalogueCard />}
      <LiveTable />
    </>
  );
}

export default function LiveMarketPage() {
  const { mode, reason, feed } = useDataMode();
  return (
    <>
      <PageHeader
        title="Live market"
        subtitle={mode === "live" ? (feed?.state === "connected" ? "Real prices from the Deriv public market-data feed." : `Signed in, but the Deriv feed is ${feed?.state ?? "not connected"}. No prices are shown until it connects.`) : `Showing demo data: ${reason ?? "checking connection"}.`}
        actions={mode === "live" && feed ? <Badge tone={feed.state === "connected" ? "bull" : "bear"}>Deriv feed {feed.state}</Badge> : <ProvenanceTag p="demo" />}
      />
      {mode === "live" ? <LiveMarket /> : mode === "demo" ? <DemoTable /> : <Card><p className="text-[13px] text-muted">Checking connection…</p></Card>}
    </>
  );
}
