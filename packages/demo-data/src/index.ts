/**
 * DEMO DATA for Stage 2 interface design only.
 *
 * Every dataset here is generated from a fixed seed and tagged
 * `provenance: "demo"`. The UI renders a permanent "DEMO DATA — not real
 * prices" banner whenever any of it is on screen. Nothing in this package
 * is fetched from a market; it must never be used for a trading decision.
 */
import {
  FOREX_INSTRUMENTS,
  type DerivFamily,
  type DerivSetupStatus,
  type ForexSetupStatus,
  type MarketKind,
} from "@ict/core";

export const DEMO = "demo" as const;

/** Small deterministic PRNG (mulberry32) so demo screens never flicker. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DemoCandle {
  time: number; // UTC seconds
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface DemoSeries {
  provenance: typeof DEMO;
  instrument: string;
  timeframe: string;
  candles: DemoCandle[];
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** Random-walk candles. Shape only: not modelled on any real market. */
export function demoCandles(opts: {
  instrument: string;
  timeframe: string;
  count: number;
  start: number;
  stepPct: number;
  decimals: number;
  seed: number;
  secondsPerBar: number;
  endTime?: number;
}): DemoSeries {
  const rnd = seeded(opts.seed);
  const end = opts.endTime ?? Date.UTC(2026, 10, 27, 21, 0) / 1000;
  const candles: DemoCandle[] = [];
  let price = opts.start;
  let drift = 0;
  for (let i = 0; i < opts.count; i++) {
    if (i % 40 === 0) drift = (rnd() - 0.5) * opts.stepPct * 0.6;
    const open = price;
    const move = (rnd() - 0.5) * 2 * opts.stepPct * price + drift * price;
    const close = open + move;
    const wick = opts.stepPct * price * rnd();
    const high = Math.max(open, close) + wick * rnd();
    const low = Math.min(open, close) - wick * rnd();
    candles.push({
      time: end - (opts.count - 1 - i) * opts.secondsPerBar,
      open: round(open, opts.decimals),
      high: round(high, opts.decimals),
      low: round(low, opts.decimals),
      close: round(close, opts.decimals),
    });
    price = close;
  }
  return { provenance: DEMO, instrument: opts.instrument, timeframe: opts.timeframe, candles };
}

// ---------- Forex ----------

export type Bias = "Bullish" | "Bearish" | "Neutral";

export interface DemoQuote {
  provenance: typeof DEMO;
  market: MarketKind;
  instrument: string;
  price: number;
  decimals: number;
  changePct: number;
  bias: Bias;
  premiumDiscount: "Premium" | "Discount" | "Equilibrium";
}

const FX_START: Record<string, number> = {
  "EUR/USD": 1.0842, "GBP/USD": 1.2675, "USD/JPY": 151.42, "USD/CHF": 0.8834, "AUD/USD": 0.6581,
  "NZD/USD": 0.5972, "USD/CAD": 1.3628, "EUR/GBP": 0.8554, "EUR/JPY": 164.18, "GBP/JPY": 191.93,
  "AUD/JPY": 99.65, "EUR/AUD": 1.6474, "GBP/AUD": 1.9259,
};

const BIASES: Bias[] = ["Bullish", "Bearish", "Neutral"];
const PD = ["Premium", "Discount", "Equilibrium"] as const;

export const demoForexQuotes: DemoQuote[] = FOREX_INSTRUMENTS.map((inst, i) => {
  const rnd = seeded(100 + i);
  return {
    provenance: DEMO,
    market: "forex",
    instrument: inst.symbol,
    price: round(FX_START[inst.symbol] ?? 1, inst.displayDecimals),
    decimals: inst.displayDecimals,
    changePct: round((rnd() - 0.5) * 1.2, 2),
    bias: BIASES[Math.floor(rnd() * 3)]!,
    premiumDiscount: PD[Math.floor(rnd() * 3)]!,
  };
});

// ---------- Deriv ----------

export interface DemoDerivInstrument {
  provenance: typeof DEMO;
  name: string;
  family: DerivFamily;
  price: number;
  decimals: number;
  changePct: number;
  bias: Bias;
  /** Annualised-style volatility reading, illustrative only. */
  volatilityReading: number;
  favourite: boolean;
}

/**
 * A sample catalogue for layout only. The real list is discovered from the
 * Deriv API (Stage A) and may differ by platform and account.
 */
const DERIV_SAMPLE: Array<[string, DerivFamily, number, number]> = [
  ["Volatility 10 Index", "volatility", 6182.402, 3],
  ["Volatility 25 Index", "volatility", 2894.115, 3],
  ["Volatility 50 Index", "volatility", 315.4421, 4],
  ["Volatility 75 Index", "volatility", 41250.37, 2],
  ["Volatility 100 Index", "volatility", 1468.92, 2],
  ["Volatility 75 (1s) Index", "volatility-1s", 7710.55, 2],
  ["Boom 500 Index", "boom-crash", 5432.118, 3],
  ["Boom 1000 Index", "boom-crash", 12684.774, 3],
  ["Crash 500 Index", "boom-crash", 3921.664, 3],
  ["Crash 1000 Index", "boom-crash", 6015.229, 3],
  ["Step Index 100", "step", 8312.4, 1],
  ["Step Index 300", "step", 9550.2, 1],
  ["Jump 25 Index", "jump", 3104.86, 2],
  ["Jump 75 Index", "jump", 158230.12, 2],
  ["Range Break 100 Index", "range-break", 2711.5, 1],
  ["Range Break 200 Index", "range-break", 3126.0, 1],
];

export const demoDerivInstruments: DemoDerivInstrument[] = DERIV_SAMPLE.map(([name, family, price, decimals], i) => {
  const rnd = seeded(500 + i);
  return {
    provenance: DEMO,
    name,
    family,
    price,
    decimals,
    changePct: round((rnd() - 0.5) * 3, 2),
    bias: BIASES[Math.floor(rnd() * 3)]!,
    volatilityReading: round(10 + rnd() * 90, 1),
    favourite: i === 3 || i === 7 || i === 10,
  };
});

export interface DemoSpike {
  provenance: typeof DEMO;
  instrument: string;
  direction: "up" | "down";
  sizePct: number;
  minutesAgo: number;
}

export const demoSpikes: DemoSpike[] = [
  { provenance: DEMO, instrument: "Boom 1000 Index", direction: "up", sizePct: 0.42, minutesAgo: 6 },
  { provenance: DEMO, instrument: "Crash 500 Index", direction: "down", sizePct: 0.61, minutesAgo: 19 },
  { provenance: DEMO, instrument: "Boom 500 Index", direction: "up", sizePct: 0.37, minutesAgo: 33 },
  { provenance: DEMO, instrument: "Jump 75 Index", direction: "down", sizePct: 0.88, minutesAgo: 51 },
];

// ---------- Setups ----------

export type ConditionResult = "pass" | "fail" | "pending";

export interface DemoCondition {
  label: string;
  result: ConditionResult;
  evidence: string;
}

export interface DemoSetup {
  provenance: typeof DEMO;
  id: string;
  market: MarketKind;
  instrument: string;
  direction: "BUY" | "SELL" | null;
  model: string;
  status: ForexSetupStatus | DerivSetupStatus;
  timeframe: string;
  htfBias: Bias;
  session: string | null;
  entry: string | null;
  stop: string | null;
  targets: string[];
  rr: number | null;
  conditions: DemoCondition[];
  reasonsFor: string[];
  reasonsAgainst: string[];
  invalidation: string;
  /** Deriv only: whether this strategy has passed per-instrument backtesting. */
  statisticallyValidated?: boolean;
  updatedMinutesAgo: number;
}

export const demoSetups: DemoSetup[] = [
  {
    provenance: DEMO, id: "fx-1", market: "forex", instrument: "EUR/USD", direction: "SELL", model: "ICT Silver Bullet",
    status: "Awaiting confirmation", timeframe: "15M → 5M", htfBias: "Bearish", session: "New York AM",
    entry: "1.08465 – 1.08490", stop: "1.08562", targets: ["1.08310", "1.08195", "1.08040"], rr: 2.4,
    conditions: [
      { label: "Higher-timeframe bias bearish (Daily, 4H)", result: "pass", evidence: "Daily lower high; 4H BOS down" },
      { label: "Inside Silver Bullet window (10:00–11:00 NY)", result: "pass", evidence: "Window active" },
      { label: "Buy-side liquidity swept", result: "pass", evidence: "Equal highs taken, close back inside" },
      { label: "Displacement + MSS on 5M", result: "pending", evidence: "Waiting for 5M close below swing low" },
      { label: "FVG for entry", result: "pending", evidence: "Forms with displacement" },
    ],
    reasonsFor: ["Aligned with Daily and 4H bias", "Clear liquidity sweep above Asian high"],
    reasonsAgainst: ["MSS not yet confirmed", "US data release in 90 minutes"],
    invalidation: "5M close above 1.08562 or window closes without MSS", updatedMinutesAgo: 4,
  },
  {
    provenance: DEMO, id: "fx-2", market: "forex", instrument: "GBP/JPY", direction: "BUY", model: "Liquidity Sweep + MSS",
    status: "Confirmed setup", timeframe: "1H → 15M", htfBias: "Bullish", session: "London",
    entry: "191.420 – 191.510", stop: "190.980", targets: ["192.300", "192.850", "193.400"], rr: 2.9,
    conditions: [
      { label: "Higher-timeframe bias bullish", result: "pass", evidence: "Weekly and Daily higher lows" },
      { label: "Price in discount of dealing range", result: "pass", evidence: "Below 50% of 4H range" },
      { label: "Sell-side liquidity swept", result: "pass", evidence: "PDL taken, closed back above" },
      { label: "Displacement + MSS", result: "pass", evidence: "15M body 1.8× ATR through swing high" },
      { label: "Entry FVG identified", result: "pass", evidence: "15M bullish FVG, CE 191.465" },
    ],
    reasonsFor: ["All model conditions confirmed", "Clean draw on liquidity at 192.850 equal highs"],
    reasonsAgainst: ["JPY volatility elevated"],
    invalidation: "15M close below 190.980", updatedMinutesAgo: 12,
  },
  {
    provenance: DEMO, id: "fx-3", market: "forex", instrument: "AUD/USD", direction: null, model: "ICT 2022 Model",
    status: "No trade", timeframe: "1H → 5M", htfBias: "Neutral", session: null,
    entry: null, stop: null, targets: [], rr: null,
    conditions: [
      { label: "Higher-timeframe bias defined", result: "fail", evidence: "Daily and 4H conflict" },
      { label: "Liquidity sweep", result: "fail", evidence: "None in the last session" },
    ],
    reasonsFor: [], reasonsAgainst: ["No higher-timeframe alignment", "No liquidity taken"],
    invalidation: "—", updatedMinutesAgo: 25,
  },
  {
    provenance: DEMO, id: "fx-4", market: "forex", instrument: "USD/JPY", direction: "SELL", model: "ICT Judas Swing",
    status: "Potential setup", timeframe: "15M → 5M", htfBias: "Bearish", session: "London",
    entry: null, stop: null, targets: ["150.920"], rr: null,
    conditions: [
      { label: "Bearish daily bias", result: "pass", evidence: "Daily MSS down" },
      { label: "False move above Asian high at London open", result: "pending", evidence: "Price approaching Asian high" },
    ],
    reasonsFor: ["Bias aligned"], reasonsAgainst: ["Judas move not yet formed"],
    invalidation: "London open passes without a sweep", updatedMinutesAgo: 8,
  },
  {
    provenance: DEMO, id: "dv-1", market: "deriv", instrument: "Volatility 75 Index", direction: "BUY", model: "Displacement + FVG",
    status: "Confirmed setup", timeframe: "1H → 5M", htfBias: "Bullish", session: null,
    entry: "41,180 – 41,215", stop: "40,940", targets: ["41,620", "41,900"], rr: 2.1,
    conditions: [
      { label: "1H structure bullish", result: "pass", evidence: "Higher high and higher low confirmed" },
      { label: "Displacement candle", result: "pass", evidence: "5M body 2.1× ATR" },
      { label: "FVG left by displacement", result: "pass", evidence: "Gap 41,180 – 41,215" },
    ],
    reasonsFor: ["Structure and displacement aligned"],
    reasonsAgainst: ["Strategy not yet validated on this instrument"],
    invalidation: "5M close below 40,940", statisticallyValidated: false, updatedMinutesAgo: 3,
  },
  {
    provenance: DEMO, id: "dv-2", market: "deriv", instrument: "Boom 1000 Index", direction: "SELL", model: "Boom/Crash price action",
    status: "Monitoring", timeframe: "15M → 1M", htfBias: "Bearish", session: null,
    entry: null, stop: null, targets: [], rr: null,
    conditions: [
      { label: "Post-spike structure shift down", result: "pending", evidence: "Waiting for 1M MSS after last spike" },
      { label: "Spike risk buffer on stop", result: "pending", evidence: "Applied when entry is defined" },
    ],
    reasonsFor: ["Drift direction matches 15M structure"],
    reasonsAgainst: ["A spike can move price sharply against a sell at any tick"],
    invalidation: "New spike high above the last swing", statisticallyValidated: false, updatedMinutesAgo: 1,
  },
  {
    provenance: DEMO, id: "dv-3", market: "deriv", instrument: "Step Index 100", direction: null, model: "Range Breakout and Retest",
    status: "No trade", timeframe: "30M → 5M", htfBias: "Neutral", session: null,
    entry: null, stop: null, targets: [], rr: null,
    conditions: [{ label: "Range boundary broken with a close", result: "fail", evidence: "Price inside range" }],
    reasonsFor: [], reasonsAgainst: ["No breakout"], invalidation: "—", statisticallyValidated: false, updatedMinutesAgo: 14,
  },
];

// ---------- Calendar (Forex only) ----------

export interface DemoEconomicEvent {
  provenance: typeof DEMO;
  /** Minutes from "now" in demo time. */
  inMinutes: number;
  currency: string;
  title: string;
  impact: "High" | "Medium" | "Low";
  previous: string;
  forecast: string;
  actual: string | null;
}

export const demoEconomicEvents: DemoEconomicEvent[] = [
  { provenance: DEMO, inMinutes: -120, currency: "EUR", title: "German Manufacturing PMI", impact: "Medium", previous: "47.1", forecast: "47.4", actual: "47.6" },
  { provenance: DEMO, inMinutes: 90, currency: "USD", title: "Core CPI m/m", impact: "High", previous: "0.3%", forecast: "0.3%", actual: null },
  { provenance: DEMO, inMinutes: 210, currency: "USD", title: "Unemployment Claims", impact: "Medium", previous: "219K", forecast: "221K", actual: null },
  { provenance: DEMO, inMinutes: 1440, currency: "GBP", title: "Bank Rate decision", impact: "High", previous: "4.50%", forecast: "4.50%", actual: null },
  { provenance: DEMO, inMinutes: 2900, currency: "USD", title: "Non-Farm Payrolls", impact: "High", previous: "143K", forecast: "160K", actual: null },
  { provenance: DEMO, inMinutes: 3100, currency: "JPY", title: "PPI y/y", impact: "Low", previous: "2.4%", forecast: "2.3%", actual: null },
];

// ---------- Journal, backtests, performance ----------

export interface DemoJournalEntry {
  provenance: typeof DEMO;
  date: string;
  market: MarketKind;
  instrument: string;
  direction: "BUY" | "SELL";
  model: string;
  rMultiple: number;
  followedPlan: boolean;
  emotion: string;
  mistake: string | null;
}

export const demoJournal: DemoJournalEntry[] = [
  { provenance: DEMO, date: "2026-11-27", market: "forex", instrument: "EUR/USD", direction: "SELL", model: "Silver Bullet", rMultiple: 2.1, followedPlan: true, emotion: "Calm", mistake: null },
  { provenance: DEMO, date: "2026-11-26", market: "deriv", instrument: "Volatility 75 Index", direction: "BUY", model: "Displacement + FVG", rMultiple: -1, followedPlan: true, emotion: "Calm", mistake: null },
  { provenance: DEMO, date: "2026-11-26", market: "forex", instrument: "GBP/USD", direction: "BUY", model: "Liquidity Sweep + MSS", rMultiple: -1, followedPlan: false, emotion: "Impatient", mistake: "Entered before MSS confirmed" },
  { provenance: DEMO, date: "2026-11-25", market: "forex", instrument: "USD/JPY", direction: "SELL", model: "Judas Swing", rMultiple: 3.0, followedPlan: true, emotion: "Confident", mistake: null },
  { provenance: DEMO, date: "2026-11-24", market: "deriv", instrument: "Crash 500 Index", direction: "BUY", model: "Boom/Crash price action", rMultiple: -1.4, followedPlan: true, emotion: "Anxious", mistake: "Spike went through stop (slippage)" },
  { provenance: DEMO, date: "2026-11-21", market: "forex", instrument: "EUR/JPY", direction: "BUY", model: "OTE", rMultiple: 1.6, followedPlan: true, emotion: "Calm", mistake: null },
];

export interface DemoBacktestRow {
  provenance: typeof DEMO;
  market: MarketKind;
  strategy: string;
  instrument: string;
  trades: number;
  winRate: number;
  profitFactor: number;
  avgR: number;
  maxDrawdownPct: number;
  maxConsecLosses: number;
}

export const demoBacktests: DemoBacktestRow[] = [
  { provenance: DEMO, market: "forex", strategy: "Silver Bullet", instrument: "EUR/USD", trades: 142, winRate: 44.4, profitFactor: 1.31, avgR: 0.21, maxDrawdownPct: 8.6, maxConsecLosses: 6 },
  { provenance: DEMO, market: "forex", strategy: "Liquidity Sweep + MSS", instrument: "GBP/USD", trades: 97, winRate: 39.2, profitFactor: 1.12, avgR: 0.09, maxDrawdownPct: 11.4, maxConsecLosses: 8 },
  { provenance: DEMO, market: "forex", strategy: "Judas Swing", instrument: "USD/JPY", trades: 64, winRate: 35.9, profitFactor: 0.94, avgR: -0.04, maxDrawdownPct: 13.2, maxConsecLosses: 9 },
  { provenance: DEMO, market: "deriv", strategy: "Displacement + FVG", instrument: "Volatility 75 Index", trades: 210, winRate: 41.0, profitFactor: 1.08, avgR: 0.05, maxDrawdownPct: 14.8, maxConsecLosses: 10 },
  { provenance: DEMO, market: "deriv", strategy: "Displacement + FVG", instrument: "Volatility 100 Index", trades: 198, winRate: 36.4, profitFactor: 0.91, avgR: -0.06, maxDrawdownPct: 17.5, maxConsecLosses: 12 },
  { provenance: DEMO, market: "deriv", strategy: "Range Breakout and Retest", instrument: "Range Break 100 Index", trades: 88, winRate: 47.7, profitFactor: 1.19, avgR: 0.12, maxDrawdownPct: 9.9, maxConsecLosses: 7 },
];

export const demoEquityCurve: { provenance: typeof DEMO; points: number[] } = (() => {
  const rnd = seeded(42);
  let eq = 10000;
  const points = [eq];
  for (let i = 0; i < 60; i++) {
    eq += (rnd() < 0.44 ? 1 : -0.5) * 100 * (0.6 + rnd());
    points.push(Math.round(eq));
  }
  return { provenance: DEMO, points };
})();

export const demoRiskProfile = {
  provenance: DEMO,
  accountCurrency: "USD",
  balance: 10000,
  riskPct: 0.5,
  maxDailyLossPct: 2,
  maxWeeklyLossPct: 5,
  maxTradesPerDay: 3,
  minRR: 2,
  todayTrades: 1,
  todayPnL: -50,
  weekPnL: 210,
} as const;

/** Every exported dataset, for the "all demo data is tagged" test. */
export const ALL_DEMO_DATASETS = {
  demoForexQuotes,
  demoDerivInstruments,
  demoSpikes,
  demoSetups,
  demoEconomicEvents,
  demoJournal,
  demoBacktests,
  demoEquityCurve,
  demoRiskProfile,
};
