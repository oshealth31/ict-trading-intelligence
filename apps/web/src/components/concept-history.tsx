"use client";

import { useEffect, useState } from "react";
import { api, type ConceptValidationResponse } from "@/lib/api";
import { Badge, Card } from "./ui";

const CHECKABLE = ["1M", "5M", "15M", "30M", "1H", "4H"];
const GAB = { timeZone: "Africa/Gaborone", dateStyle: "medium", timeStyle: "short" } as const;

const VERDICT: Record<string, { text: string; tone: "bull" | "bear" | undefined }> = {
  "better-than-random": { text: "Differs from random", tone: "bull" },
  "worse-than-random": { text: "Worse than random", tone: "bear" },
  "no-difference": { text: "No measurable difference", tone: undefined },
  "insufficient-data": { text: "Not enough data", tone: undefined },
};

const pct = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);

/** How each ICT concept actually behaved on this index and timeframe (Deriv Stage D). */
export function ConceptHistory({ symbol, tf, initial }: { symbol: string; tf: string; initial: ConceptValidationResponse | null | undefined }) {
  const [data, setData] = useState<ConceptValidationResponse | null>(initial ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(initial ?? null);
    setError(null);
  }, [initial, symbol, tf]);

  if (!CHECKABLE.includes(tf)) {
    return (
      <Card title="History check">
        <p className="text-xs text-muted">Concept checks run on {CHECKABLE.join(", ")}. Bars built from ticks are checked with tick backtesting (Stage G).</p>
      </Card>
    );
  }

  const run = (refresh: boolean) => {
    setBusy(true);
    setError(null);
    api
      .conceptValidation(symbol, tf, refresh)
      .then(setData)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <Card
      title={`History check · ${tf}`}
      action={
        <button onClick={() => run(!!data)} disabled={busy} className="rounded-md border border-line px-2 py-1 text-[11px] text-accent disabled:opacity-50">
          {busy ? "Checking…" : data ? "Re-check" : "Check against history"}
        </button>
      }
    >
      {!data && !busy && !error && (
        <p className="text-xs text-muted">
          Tests how each ICT concept behaved on this index and timeframe after it was confirmed, against random zones of the same size and distance. Takes a few seconds.
        </p>
      )}
      {error && <p className="text-xs text-bear">{error}</p>}
      {data && (
        <>
          <ul className="space-y-3">
            {data.validation.results.map((r) => (
              <li key={r.key}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-medium">{r.label}</span>
                  <Badge tone={VERDICT[r.verdict]!.tone}>{VERDICT[r.verdict]!.text}</Badge>
                </div>
                {r.verdict !== "insufficient-data" && (
                  <p className="num mt-0.5 text-[12px] text-muted">
                    {pct(r.rate)} vs {pct(r.baselineRate)} random · {r.events} events · 95% range {pct(r.ciLow)} to {pct(r.ciHigh)}
                  </p>
                )}
                <p className="mt-0.5 text-[11px] text-faint">{r.verdict === "insufficient-data" ? r.summary : r.question}</p>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[11px] text-faint">
            {data.validation.bars.toLocaleString()} closed bars
            {data.validation.from ? ` from ${new Date(data.validation.from * 1000).toLocaleDateString("en-GB", { timeZone: "Africa/Gaborone" })}` : ""}, checked {new Date(data.computedAt).toLocaleString("en-GB", GAB)}. {data.note}
          </p>
        </>
      )}
    </Card>
  );
}
