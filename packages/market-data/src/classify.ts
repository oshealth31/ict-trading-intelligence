import { FOREX_INSTRUMENTS, type DerivFamily } from "@ict/core";
import type { DiscoveredInstrument } from "./types";

/** Raw `active_symbols` item, per the Deriv API documentation. */
export interface RawActiveSymbol {
  underlying_symbol?: string;
  underlying_symbol_name?: string;
  /** Older gateways used these names; accepted as fallbacks. */
  symbol?: string;
  display_name?: string;
  market?: string;
  submarket?: string;
  subgroup?: string;
  pip_size?: number;
  pip?: number;
  exchange_is_open?: number;
  is_trading_suspended?: number;
}

const SUPPORTED_FX = new Set(FOREX_INSTRUMENTS.map((i) => i.symbol));

/** "frxEURUSD" → "EUR/USD". Returns null for anything else. */
export function forexSymbolFromApi(apiSymbol: string): string | null {
  const m = /^frx([A-Z]{3})([A-Z]{3})$/.exec(apiSymbol);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** "EUR/USD" → "frxEURUSD". */
export function apiSymbolFromForex(symbol: string): string {
  return `frx${symbol.replace("/", "")}`;
}

/**
 * Classifies a synthetic index into a family from its display name.
 * Names are matched rather than codes because the documentation does not
 * list submarket codes; unrecognised products fall into "other" and are
 * still shown. Rules are checked most-specific first.
 */
export function familyFromName(name: string): DerivFamily {
  const n = name.toLowerCase();
  if (/volatility/.test(n) && /\(1s\)|1s\b/.test(n)) return "volatility-1s";
  if (/^volatility/.test(n)) return "volatility";
  if (/^(boom|crash)\b/.test(n)) return "boom-crash";
  if (/multi\s*step/.test(n)) return "multi-step";
  if (/skew/.test(n)) return "skew-step";
  if (/^step/.test(n)) return "step";
  if (/^jump/.test(n)) return "jump";
  if (/range\s*break/.test(n)) return "range-break";
  if (/\bdex\b/.test(n)) return "dex";
  if (/drift/.test(n)) return "drift-switch";
  if (/trek/.test(n)) return "trek";
  if (/hybrid/.test(n)) return "hybrid";
  return "other";
}

/** Converts a provider pip value to display decimals. */
export function decimalsFromPip(pip: number | undefined): number {
  if (pip === undefined || !Number.isFinite(pip) || pip <= 0) return 5;
  if (pip >= 1 && Number.isInteger(pip)) return pip; // already a count of decimals
  return Math.max(0, Math.round(-Math.log10(pip)));
}

/**
 * Turns the active_symbols list into instruments we can analyse:
 * supported Forex pairs and all synthetic indices. Other markets
 * (commodities, stock indices, crypto) are skipped.
 */
export function classifyActiveSymbols(raw: RawActiveSymbol[]): DiscoveredInstrument[] {
  const out: DiscoveredInstrument[] = [];
  for (const r of raw) {
    const apiSymbol = r.underlying_symbol ?? r.symbol;
    const name = r.underlying_symbol_name ?? r.display_name ?? apiSymbol;
    if (!apiSymbol || !name) continue;
    const rawMarket = (r.market ?? "").toLowerCase();
    const base = {
      apiSymbol,
      name,
      decimals: decimalsFromPip(r.pip_size ?? r.pip),
      isOpen: r.exchange_is_open === 1,
      isSuspended: r.is_trading_suspended === 1,
      rawMarket: r.market ?? "",
      rawSubmarket: r.submarket ?? "",
    };
    const fx = forexSymbolFromApi(apiSymbol);
    if (rawMarket === "forex" || fx) {
      if (fx && SUPPORTED_FX.has(fx)) out.push({ ...base, market: "forex", forexSymbol: fx, family: null });
      continue;
    }
    if (rawMarket.includes("synthetic") || rawMarket === "derived") {
      out.push({ ...base, market: "deriv", forexSymbol: null, family: familyFromName(name) });
    }
  }
  return out.sort((a, b) => a.market.localeCompare(b.market) || a.name.localeCompare(b.name, "en", { numeric: true }));
}
