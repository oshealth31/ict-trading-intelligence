"use client";

import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import { Search, Star, TriangleAlert, Zap } from "lucide-react";
import { familyProfile, formatPrice } from "@ict/core";
import { demoBacktests, demoDerivInstruments, demoSetups, demoSpikes } from "@ict/demo-data";
import { SetupCard } from "@/components/setup-card";
import { Badge, BiasPill, Card, Change, PageHeader, ProvenanceTag, StageNotice, Stat, Table, Td } from "@/components/ui";

const FAV_KEY = "ict.deriv.favourites";

export function DerivDashboard() {
  const [query, setQuery] = useState("");
  const [onlyFavs, setOnlyFavs] = useState(false);
  const [favs, setFavs] = useState<string[]>(() => demoDerivInstruments.filter((d) => d.favourite).map((d) => d.name));
  const [selected, setSelected] = useState("Volatility 75 Index");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(FAV_KEY);
      if (raw) setFavs(JSON.parse(raw) as string[]);
    } catch {
      /* ignore */
    }
  }, []);

  const toggleFav = (name: string) => {
    setFavs((f) => {
      const next = f.includes(name) ? f.filter((x) => x !== name) : [...f, name];
      try {
        window.localStorage.setItem(FAV_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const list = useMemo(
    () => demoDerivInstruments.filter((d) => d.name.toLowerCase().includes(query.toLowerCase()) && (!onlyFavs || favs.includes(d.name))),
    [query, onlyFavs, favs],
  );
  const inst = demoDerivInstruments.find((d) => d.name === selected) ?? demoDerivInstruments[0]!;
  const profile = familyProfile(inst.family);
  const setups = demoSetups.filter((s) => s.market === "deriv" && s.instrument === inst.name);
  const allDerivSetups = demoSetups.filter((s) => s.market === "deriv");
  const stats = demoBacktests.filter((b) => b.market === "deriv" && b.instrument === inst.name);
  const spikes = demoSpikes; // recent spikes across Boom, Crash and Jump indices

  return (
    <>
      <PageHeader
        title="Deriv synthetic dashboard"
        subtitle="Synthetic indices analysed on their own terms: no Forex sessions, no news calendar, chart-based liquidity only."
        actions={<ProvenanceTag p="demo" />}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Instruments (sample)" value={demoDerivInstruments.length} hint="Live list comes from the Deriv API" />
        <Stat label="Monitoring" value={allDerivSetups.filter((s) => s.status === "Monitoring").length} tone="gold" />
        <Stat label="Confirmed setups" value={allDerivSetups.filter((s) => s.status === "Confirmed setup").length} tone="bull" />
        <Stat label="Validated strategies" value="0" hint="None pass per-instrument backtests yet" />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[340px_1fr]">
        <Card title="Instruments" action={<button onClick={() => setOnlyFavs((v) => !v)} className={clsx("text-xs", onlyFavs ? "text-gold" : "text-muted")}>{onlyFavs ? "★ Watchlist" : "☆ All"}</button>} padded={false}>
          <div className="border-b border-line p-3">
            <label className="flex items-center gap-2 rounded-lg border border-line bg-navy-950 px-2.5 py-1.5">
              <Search className="h-4 w-4 text-faint" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search synthetic indices" className="w-full bg-transparent text-[13px] outline-none placeholder:text-faint" />
            </label>
          </div>
          <ul className="max-h-[520px] divide-y divide-line overflow-y-auto">
            {list.map((d) => (
              <li key={d.name} className={clsx("flex items-center gap-2 px-3 py-2", d.name === selected && "bg-accent-soft")}>
                <button onClick={() => toggleFav(d.name)} aria-label={favs.includes(d.name) ? "Remove from watchlist" : "Add to watchlist"}>
                  <Star className={clsx("h-4 w-4", favs.includes(d.name) ? "fill-gold text-gold" : "text-faint")} />
                </button>
                <button onClick={() => setSelected(d.name)} className="flex flex-1 items-center gap-2 text-left">
                  <span className="flex-1 truncate text-[13px]">{d.name}</span>
                  <span className="num text-[12px] text-muted">{formatPrice(d.price, d.decimals)}</span>
                  <span className="w-14 text-right"><Change pct={d.changePct} /></span>
                </button>
              </li>
            ))}
            {list.length === 0 && <li className="px-4 py-6 text-center text-xs text-faint">No instruments match.</li>}
          </ul>
        </Card>

        <div className="space-y-4">
          <Card
            title={
              <span className="flex items-center gap-2">
                {inst.name}
                <Badge>{profile.label}</Badge>
              </span>
            }
            action={<span className="num text-lg font-semibold">{formatPrice(inst.price, inst.decimals)}</span>}
          >
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div><div className="text-[10px] uppercase tracking-wider text-faint">Directional bias</div><div className="mt-1"><BiasPill bias={inst.bias} /></div></div>
              <div><div className="text-[10px] uppercase tracking-wider text-faint">Structure (1H)</div><div className="mt-1 text-[13px]">{inst.bias === "Bearish" ? "Lower highs, BOS down" : inst.bias === "Bullish" ? "Higher lows, BOS up" : "Ranging"}</div></div>
              <div><div className="text-[10px] uppercase tracking-wider text-faint">Volatility reading</div><div className="num mt-1 text-[13px]">{inst.volatilityReading}</div></div>
              <div><div className="text-[10px] uppercase tracking-wider text-faint">Feed</div><div className="mt-1"><Badge tone="bear">Not connected</Badge></div></div>
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <div className="mb-1.5 text-[11px] uppercase tracking-wider text-faint">Analysis focus for this family</div>
                <div className="flex flex-wrap gap-1.5">{profile.focus.map((f) => <Badge key={f}>{f}</Badge>)}</div>
              </div>
              <div>
                <div className="mb-1.5 text-[11px] uppercase tracking-wider text-faint">Cautions</div>
                <ul className="space-y-1 text-[13px] text-muted">
                  <li className="flex gap-1.5"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold" />Liquidity zones are chart levels, not verified orders.</li>
                  {profile.cautions.map((c) => <li key={c} className="flex gap-1.5"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold" />{c}</li>)}
                </ul>
              </div>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-line p-3">
                <div className="text-[11px] uppercase tracking-wider text-faint">Liquidity zones (chart-based)</div>
                <ul className="num mt-1.5 space-y-1 text-[13px]">
                  <li className="flex justify-between"><span className="text-bull">Swing high cluster</span><span>{formatPrice(inst.price * 1.006, inst.decimals)}</span></li>
                  <li className="flex justify-between"><span className="text-bear">Equal lows</span><span>{formatPrice(inst.price * 0.993, inst.decimals)}</span></li>
                </ul>
              </div>
              <div className="rounded-lg border border-line p-3">
                <div className="text-[11px] uppercase tracking-wider text-faint">Active FVGs</div>
                <ul className="num mt-1.5 space-y-1 text-[13px]">
                  <li className="flex justify-between"><span className="text-bull">Bullish · 5M</span><span>{formatPrice(inst.price * 0.9982, inst.decimals)} – {formatPrice(inst.price * 0.9988, inst.decimals)}</span></li>
                  <li className="flex justify-between"><span className="text-bear">Bearish · 1H</span><span>{formatPrice(inst.price * 1.004, inst.decimals)} – {formatPrice(inst.price * 1.0048, inst.decimals)}</span></li>
                </ul>
              </div>
            </div>
          </Card>

          {setups.length > 0 ? (
            <div className="space-y-3">{setups.map((s) => <SetupCard key={s.id} s={s} />)}</div>
          ) : (
            <Card><p className="text-[13px] text-muted">No potential or confirmed setups on {inst.name}. Status: <span className="text-ink">Monitoring</span>.</p></Card>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            {(inst.family === "boom-crash" || inst.family === "jump") && (
              <Card title={<span className="flex items-center gap-1.5"><Zap className="h-4 w-4 text-gold" />Recent spikes</span>} padded={false}>
                <ul className="divide-y divide-line">
                  {spikes.map((s) => (
                    <li key={s.instrument + s.minutesAgo} className="flex items-center gap-2 px-4 py-2 text-[13px]">
                      <span className="flex-1">{s.instrument}</span>
                      <span className={clsx("num", s.direction === "up" ? "text-bull" : "text-bear")}>{s.direction === "up" ? "▲" : "▼"} {s.sizePct}%</span>
                      <span className="w-20 text-right text-xs text-faint">{s.minutesAgo} min ago</span>
                    </li>
                  ))}
                </ul>
                <p className="border-t border-line px-4 py-2 text-[11px] text-faint">Spikes are recorded, never timed or predicted.</p>
              </Card>
            )}
            <Card title="Historical strategy performance" padded={false}>
              {stats.length ? (
                <Table head={["Strategy", "Trades", "Win %", "PF", "Max DD"]}>
                  {stats.map((b) => (
                    <tr key={b.strategy}>
                      <Td>{b.strategy}</Td>
                      <Td className="num">{b.trades}</Td>
                      <Td className="num">{b.winRate}%</Td>
                      <Td className={clsx("num", b.profitFactor >= 1 ? "text-bull" : "text-bear")}>{b.profitFactor}</Td>
                      <Td className="num">{b.maxDrawdownPct}%</Td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <p className="p-4 text-[13px] text-muted">No backtests for {inst.name} yet. Results on other indices do not carry over.</p>
              )}
            </Card>
            <Card title="Risk information">
              <ul className="space-y-1.5 text-[13px] text-muted">
                <li>Risk model: contract-based (not Forex pips)</li>
                <li>Contract specs: retrieved per instrument in Stage F</li>
                <li>Sudden-move buffer: {inst.family === "boom-crash" || inst.family === "jump" ? "required on stops" : "standard"}</li>
              </ul>
            </Card>
          </div>
          <StageNotice stage="Stages A–H">Live Deriv instruments, ticks, synthetic-specific detection and per-instrument validation are built in the Deriv stages.</StageNotice>
        </div>
      </div>
    </>
  );
}
