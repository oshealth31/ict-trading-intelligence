"use client";

import { useEffect, useState } from "react";
import { DEFAULT_FOREX_WINDOWS, formatInZone, resolveWindow, type ResolvedWindow } from "@ict/core";
import { Badge, Card } from "./ui";

const DISPLAY_ZONE = "Africa/Gaborone";

/**
 * Real calculation, not demo: today's configured windows converted from
 * their home time zones into the display zone, DST-aware.
 */
export function SessionsCard({ kinds = ["session", "killzone"] }: { kinds?: Array<"session" | "killzone" | "macro"> }) {
  const [rows, setRows] = useState<ResolvedWindow[] | null>(null);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    const d = new Date();
    setNow(d);
    setRows(
      DEFAULT_FOREX_WINDOWS.filter((w) => kinds.includes(w.kind)).map((w) => {
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: w.zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d).split("-").map(Number) as [number, number, number];
        return resolveWindow(w, parts[0], parts[1], parts[2]);
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kinds.join(",")]);

  return (
    <Card title="Trading sessions & kill zones" action={<span className="text-[11px] text-faint">Your time ({DISPLAY_ZONE})</span>} padded={false}>
      <ul className="divide-y divide-line">
        {(rows ?? []).map((w) => {
          const active = now && now >= w.startUtc && now < w.endUtc;
          return (
            <li key={w.id} className="flex items-center gap-3 px-4 py-2 text-[13px]">
              <span className={active ? "h-2 w-2 rounded-full bg-bull" : "h-2 w-2 rounded-full bg-line-strong"} />
              <span className="flex-1">{w.label}</span>
              {active && <Badge tone="bull">Active</Badge>}
              <span className="num text-muted">
                {formatInZone(w.startUtc, DISPLAY_ZONE)}–{formatInZone(w.endUtc, DISPLAY_ZONE)}
              </span>
            </li>
          );
        })}
        {!rows && <li className="px-4 py-3 text-xs text-faint">Calculating…</li>}
      </ul>
      <p className="border-t border-line px-4 py-2 text-[11px] text-faint">Configured windows (not demo). Daylight saving handled per date. Editable in Settings.</p>
    </Card>
  );
}
