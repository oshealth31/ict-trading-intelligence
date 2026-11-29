"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { MARKET_FEATURES, isMarketKind, type MarketFeatures, type MarketKind } from "@ict/core";

interface MarketState {
  market: MarketKind;
  features: MarketFeatures;
  setMarket: (m: MarketKind) => void;
}

const MarketContext = createContext<MarketState | null>(null);
const STORAGE_KEY = "ict.market";

export function MarketProvider({ children }: { children: ReactNode }) {
  const [market, setMarketState] = useState<MarketKind>("forex");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (isMarketKind(saved)) setMarketState(saved);
    } catch {
      // Storage unavailable: keep the default.
    }
  }, []);

  const setMarket = useCallback((m: MarketKind) => {
    setMarketState(m);
    try {
      window.localStorage.setItem(STORAGE_KEY, m);
    } catch {
      // Ignore storage errors.
    }
  }, []);

  return (
    <MarketContext.Provider value={{ market, features: MARKET_FEATURES[market], setMarket }}>
      {children}
    </MarketContext.Provider>
  );
}

export function useMarket(): MarketState {
  const ctx = useContext(MarketContext);
  if (!ctx) throw new Error("useMarket must be used inside MarketProvider");
  return ctx;
}
