/**
 * TEST-ONLY mock of the documented Deriv message formats. Used by unit
 * tests to exercise the client (requests, subscriptions, reconnection).
 * It is never wired into the API or the web app.
 */
import { WebSocketServer, type WebSocket } from "ws";

export interface MockDeriv {
  url: string;
  port: number;
  sockets: Set<WebSocket>;
  received: Array<Record<string, unknown>>;
  pushTick(symbol: string, epoch: number, quote: number): void;
  dropAll(): void;
  close(): Promise<void>;
}

export interface MockCandle {
  epoch: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export async function startMockDeriv(
  port = 0,
  opts: {
    endEpoch?: () => number;
    /** Optional price series for local checks; the default is a gentle zigzag. */
    candles?: (granularity: number, end: number, count: number) => MockCandle[];
    /** Makes candle requests fail, e.g. to mimic the feed refusing some timeframes. */
    candleError?: (granularity: number) => { code: string; message: string } | null;
    /**
     * Tick history as [epoch, quote] pairs. ticks_history then honours
     * start/end/count like the real API: a full page is the newest `count`
     * ticks up to `end` (counted back from end).
     */
    tickHistory?: () => Array<[number, number]>;
    /** Most ticks one history request returns (the live feed gives about 2,000). */
    historyPageCap?: number;
    /** Multiplier terms for contracts_for / proposal (set to null to offer none). */
    multipliers?: { range: number[]; minStake: number; maxStake: number; commissionRate: number; stopOutFraction: number } | null;
    /** Spot price used by proposal answers. */
    spot?: () => number;
    /** Raw trading_times payload to return. */
    tradingTimes?: unknown;
  } = {},
): Promise<MockDeriv> {
  const endEpoch = opts.endEpoch ?? (() => 1_800_000_000);
  const wss = new WebSocketServer({ port });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  const actualPort = (wss.address() as { port: number }).port;
  const sockets = new Set<WebSocket>();
  const received: Array<Record<string, unknown>> = [];
  const subs = new Map<WebSocket, Map<string, string>>();
  let subCounter = 0;

  wss.on("connection", (ws) => {
    sockets.add(ws);
    subs.set(ws, new Map());
    ws.on("close", () => {
      sockets.delete(ws);
      subs.delete(ws);
    });
    ws.on("message", (raw) => {
      const req = JSON.parse(String(raw)) as Record<string, unknown>;
      received.push(req);
      const req_id = req.req_id;
      const send = (m: Record<string, unknown>) => ws.send(JSON.stringify({ echo_req: req, req_id, ...m }));
      if (req.ping) return send({ msg_type: "ping", ping: "pong" });
      if (req.active_symbols) {
        return send({
          msg_type: "active_symbols",
          active_symbols: [
            { underlying_symbol: "frxEURUSD", underlying_symbol_name: "EUR/USD", market: "forex", submarket: "major_pairs", pip_size: 0.00001, exchange_is_open: 1, is_trading_suspended: 0 },
            { underlying_symbol: "R_75", underlying_symbol_name: "Volatility 75 Index", market: "synthetic_index", submarket: "random_index", pip_size: 0.0001, exchange_is_open: 1, is_trading_suspended: 0 },
            { underlying_symbol: "BOOM1000", underlying_symbol_name: "Boom 1000 Index", market: "synthetic_index", submarket: "crash_index", pip_size: 0.001, exchange_is_open: 1, is_trading_suspended: 0 },
          ],
        });
      }
      if (req.ticks_history === "BAD") return send({ msg_type: "history", error: { code: "InvalidSymbol", message: "Symbol BAD invalid." } });
      if (req.ticks_history && req.style === "candles") {
        const g = Number(req.granularity ?? 60);
        const count = Math.min(Number(req.count ?? 10), opts.historyPageCap ?? Infinity);
        const e0 = req.end && req.end !== "latest" ? Number(req.end) : endEpoch();
        const end = e0 - (e0 % g);
        const failure = opts.candleError?.(g);
        if (failure) return send({ msg_type: "candles", error: failure });
        if (opts.candles) return send({ msg_type: "candles", candles: opts.candles(g, end, count), pip_size: 5 });
        const candles = Array.from({ length: count }, (_, i) => {
          const epoch = end - (count - 1 - i) * g;
          // Gentle zigzag so structure tools have something to find.
          const o = 100 + i * 0.2 + 6 * Math.sin(i / 7);
          const c = 100 + (i + 1) * 0.2 + 6 * Math.sin((i + 1) / 7);
          return { epoch, open: o, high: Math.max(o, c) + 0.5, low: Math.min(o, c) - 0.5, close: c };
        });
        return send({ msg_type: "candles", candles, pip_size: 2 });
      }
      if (req.contracts_for) {
        const m = opts.multipliers === undefined ? { range: [50, 100, 200, 300, 500], minStake: 1, maxStake: 500, commissionRate: 0.00029, stopOutFraction: 1 } : opts.multipliers;
        // Like the live feed: multiplier entries carry default_stake but no min/max stake.
        const available = m ? (["MULTUP", "MULTDOWN"] as const).map((t) => ({ contract_type: t, contract_category: "multiplier", multiplier_range: m.range, default_stake: 2, cancellation_range: ["5m", "60m"] })) : [];
        return send({ msg_type: "contracts_for", contracts_for: { available } });
      }
      if (req.proposal) {
        const m = opts.multipliers === undefined ? { range: [50, 100, 200, 300, 500], minStake: 1, maxStake: 500, commissionRate: 0.00029, stopOutFraction: 1 } : opts.multipliers;
        if (!m) return send({ msg_type: "proposal", error: { code: "ContractBuyValidationError", message: "Trading is not offered for this asset." } });
        const stake = Number(req.amount);
        const mult = Number(req.multiplier);
        const spot = opts.spot ? opts.spot() : 1000;
        const up = req.contract_type === "MULTUP";
        const commission = Math.round(stake * mult * m.commissionRate * 100) / 100;
        const priceFor = (loss: number) => spot * (1 + ((up ? -1 : 1) * (loss - commission)) / (stake * mult));
        const lo = (req.limit_order ?? {}) as { stop_loss?: number; take_profit?: number };
        const limit: Record<string, unknown> = { stop_out: { order_amount: -stake * m.stopOutFraction, value: String(priceFor(stake * m.stopOutFraction)) } };
        if (lo.stop_loss !== undefined) limit.stop_loss = { order_amount: -lo.stop_loss, value: String(priceFor(lo.stop_loss)) };
        if (lo.take_profit !== undefined) limit.take_profit = { order_amount: lo.take_profit, value: String(spot * (1 + ((up ? 1 : -1) * (lo.take_profit + commission)) / (stake * mult))) };
        if (stake < m.minStake || stake > m.maxStake) return send({ msg_type: "proposal", error: { code: "ContractBuyValidationError", message: `Stake must be between ${m.minStake} and ${m.maxStake}.` } });
        return send({ msg_type: "proposal", proposal: { contract_details: { minimum_stake: m.minStake.toFixed(2), maximum_stake: m.maxStake.toFixed(2) }, ask_price: stake, commission, multiplier: mult, spot, limit_order: limit, validation_params: { stake: { min: String(m.minStake), max: String(m.maxStake) }, stop_loss: { min: String(commission + 0.01), max: String(stake * m.stopOutFraction) } } } });
      }
      if (req.trading_times) {
        return opts.tradingTimes ? send({ msg_type: "trading_times", trading_times: opts.tradingTimes }) : send({ msg_type: "error", error: { code: "NotAvailable", message: "No trading times in mock" } });
      }
      if (req.ticks_history && req.style === "ticks" && opts.tickHistory) {
        const all = opts.tickHistory();
        const end = req.end && req.end !== "latest" ? Number(req.end) : Infinity;
        const start = req.start !== undefined ? Number(req.start) : -Infinity;
        const count = Math.min(Number(req.count ?? 5000), opts.historyPageCap ?? Infinity);
        const inRange = all.filter(([e]) => e >= start && e <= end).slice(-count);
        return send({ msg_type: "history", history: { prices: inRange.map((x) => x[1]), times: inRange.map((x) => x[0]) }, pip_size: 2 });
      }
      if (req.ticks_history && req.style === "ticks") {
        const count = Number(req.count ?? 5);
        return send({ msg_type: "history", history: { prices: Array.from({ length: count }, (_, i) => 50 + i), times: Array.from({ length: count }, (_, i) => 1_800_000_000 + i * 2) }, pip_size: 2 });
      }
      if (req.ticks) {
        const id = `sub-${++subCounter}`;
        subs.get(ws)!.set(String(req.ticks), id);
        const cur = opts.tickHistory?.().at(-1);
        return send({ msg_type: "tick", tick: { symbol: req.ticks, epoch: cur?.[0] ?? 1_800_000_000, quote: cur?.[1] ?? 41000.5, pip_size: 2, id }, subscription: { id } });
      }
      if (req.forget) return send({ msg_type: "forget", forget: 1 });
      return send({ msg_type: "error", error: { code: "UnrecognisedRequest", message: "Unrecognised request" } });
    });
  });

  return {
    url: `ws://127.0.0.1:${actualPort}`,
    port: actualPort,
    sockets,
    received,
    pushTick(symbol, epoch, quote) {
      for (const [ws, m] of subs) {
        const id = m.get(symbol);
        if (id) ws.send(JSON.stringify({ msg_type: "tick", tick: { symbol, epoch, quote, pip_size: 2, id }, subscription: { id }, echo_req: { ticks: symbol, subscribe: 1 } }));
      }
    },
    dropAll() {
      for (const s of sockets) s.terminate();
    },
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.terminate();
        wss.close(() => r());
      }),
  };
}
