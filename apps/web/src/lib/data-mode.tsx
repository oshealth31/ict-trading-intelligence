"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { FeedStatus } from "@ict/market-data";
import { api, type Health } from "./api";

/**
 * Decides, honestly, whether screens can show real data:
 * - "live": API reachable, signed in → real instruments, candles and ticks
 * - "demo": API unreachable or not signed in → demo data with banner
 * The feed state is reported separately: a live session can still have a
 * disconnected or unavailable feed, which is shown as such.
 */
export type DataMode = "checking" | "live" | "demo";

interface DataModeState {
  mode: DataMode;
  health: Health | null;
  feed: FeedStatus | null;
  user: { email: string; role: string } | null;
  reason: string | null;
  refresh: () => void;
}

const Ctx = createContext<DataModeState | null>(null);

export function DataModeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Omit<DataModeState, "refresh">>({ mode: "checking", health: null, feed: null, user: null, reason: null });

  const check = useCallback(async () => {
    try {
      const health = await api.health();
      try {
        const user = await api.me();
        setState({ mode: user ? "live" : "demo", health, feed: health.feed, user, reason: user ? null : "Not signed in" });
      } catch (e) {
        setState({ mode: "demo", health, feed: health.feed, user: null, reason: e instanceof Error ? e.message : "Not signed in" });
      }
    } catch {
      setState({ mode: "demo", health: null, feed: null, user: null, reason: "API server not reachable" });
    }
  }, []);

  useEffect(() => {
    void check();
    const t = setInterval(() => void check(), 15000);
    return () => clearInterval(t);
  }, [check]);

  return <Ctx.Provider value={{ ...state, refresh: () => void check() }}>{children}</Ctx.Provider>;
}

export function useDataMode(): DataModeState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useDataMode must be used inside DataModeProvider");
  return ctx;
}

/** Pages whose content is still demo data in every mode (until their stage). */
export const ALWAYS_DEMO_ROUTES = new Set(["/dashboard", "/calendar", "/backtesting", "/journal", "/risk"]);
/** Pages that show real data when the mode is live. */
export const LIVE_CAPABLE_ROUTES = new Set(["/live-market", "/chart-analysis", "/signals", "/ai-analyst"]);

export function showsDemo(pathname: string, mode: DataMode): boolean {
  if (ALWAYS_DEMO_ROUTES.has(pathname)) return true;
  if (LIVE_CAPABLE_ROUTES.has(pathname)) return mode !== "live";
  return false;
}
