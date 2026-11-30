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
  trade_count?: number;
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

/**
 * Submarket codes seen in the live active_symbols response on 2026-11-30.
 * The code decides the family when it is known; the display name breaks
 * ties inside a submarket (1s volatility, multi/skew step) and is the
 * fallback for codes Deriv adds later.
 */
export const SUBMARKET_FAMILIES: Readonly<Record<string, DerivFamily>> = {
  random_index: "volatility",
  crash_index: "boom-crash",
  jump_index: "jump",
  range_index: "range-break",
  step_index: "step",
  random_daily: "daily-trend",
  forex_basket: "forex-basket",
  commodity_basket: "commodity-basket",
};

export function familyOf(submarket: string | undefined, name: string, apiSymbol = ""): DerivFamily {
  const byName = familyFromName(name);
  const byCode = submarket ? SUBMARKET_FAMILIES[submarket] : undefined;
  if (!byCode) return byName;
  if (byCode === "volatility") return byName === "volatility-1s" || /^1HZ/.test(apiSymbol) ? "volatility-1s" : "volatility";
  if (byCode === "step" && (byName === "multi-step" || byName === "skew-step")) return byName;
  return byCode;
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
      out.push({ ...base, market: "deriv", forexSymbol: null, family: familyOf(r.submarket, name, apiSymbol) });
    }
  }
  return out.sort((a, b) => a.market.localeCompare(b.market) || a.name.localeCompare(b.name, "en", { numeric: true }));
}

export interface CatalogueChanges {
  added: string[];
  removed: string[];
  suspended: string[];
  resumed: string[];
}

/** Differences between two discovery runs, by API symbol. */
export function diffCatalogue(before: DiscoveredInstrument[], after: DiscoveredInstrument[]): CatalogueChanges {
  const prev = new Map(before.filter((i) => i.listed !== false).map((i) => [i.apiSymbol, i]));
  const next = new Map(after.map((i) => [i.apiSymbol, i]));
  const out: CatalogueChanges = { added: [], removed: [], suspended: [], resumed: [] };
  for (const [s, i] of next) {
    const p = prev.get(s);
    if (!p) out.added.push(s);
    else if (!p.isSuspended && i.isSuspended) out.suspended.push(s);
    else if (p.isSuspended && !i.isSuspended) out.resumed.push(s);
  }
  for (const s of prev.keys()) if (!next.has(s)) out.removed.push(s);
  return out;
}
