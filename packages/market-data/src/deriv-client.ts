import { aggregatedFrom } from "./series";
import { classifyActiveSymbols, type RawActiveSymbol } from "./classify";
import { granularityOf, isNative, isSupportedTimeframe, nominalSeconds } from "./timeframes";
import { markCompleteness, validateCandles } from "./validate";
import {
  ProviderError,
  type Candle,
  type CandleSeries,
  type DiscoveredInstrument,
  type FeedStatus,
  type MarketDataProvider,
  type Tick,
} from "./types";

/** Minimal WebSocket surface we rely on (browser / Node 22 / `ws`). */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
export type WebSocketCtor = new (url: string) => WebSocketLike;

export interface DerivClientOptions {
  /** Public market-data WebSocket URL from the Deriv API documentation. */
  url: string;
  WebSocketImpl?: WebSocketCtor;
  requestTimeoutMs?: number;
  pingIntervalMs?: number;
  /** Reconnect backoff: base delay, doubled per attempt, capped. */
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** After this many failed attempts the feed is reported "unavailable" (retries continue). */
  unavailableAfter?: number;
  now?: () => number;
}

interface Pending {
  resolve: (msg: DerivMessage) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface DerivMessage {
  msg_type?: string;
  req_id?: number;
  error?: { code?: string; message?: string };
  subscription?: { id: string };
  tick?: { symbol?: string; epoch?: number; quote?: number; bid?: number; ask?: number; pip_size?: number };
  history?: { prices?: number[]; times?: number[] };
  candles?: Array<{ open: number; high: number; low: number; close: number; epoch: number }>;
  active_symbols?: RawActiveSymbol[];
  pip_size?: number;
  [k: string]: unknown;
}

interface TickSub {
  symbol: string;
  listeners: Set<(t: Tick) => void>;
  subscriptionId: string | null;
  inFlight: boolean;
}

const OPEN = 1;
const MAX_COUNT = 5000;

/**
 * Deriv market-data provider over the documented public WebSocket.
 * Read-only: it sends only market-data requests (active_symbols, ticks,
 * ticks_history, forget, ping) and has no code path for trading calls.
 */
export class DerivClient implements MarketDataProvider {
  readonly name = "deriv";
  private ws: WebSocketLike | null = null;
  private reqId = 0;
  private pending = new Map<number, Pending>();
  private subs = new Map<string, TickSub>();
  private statusListeners = new Set<(s: FeedStatus) => void>();
  private st: FeedStatus;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByUser = false;
  private openWaiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  private readonly opts: Required<Omit<DerivClientOptions, "WebSocketImpl">> & { WebSocketImpl: WebSocketCtor };

  constructor(options: DerivClientOptions) {
    const Impl = options.WebSocketImpl ?? (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
    if (!Impl) throw new Error("No WebSocket implementation available");
    this.opts = {
      url: options.url,
      WebSocketImpl: Impl,
      requestTimeoutMs: options.requestTimeoutMs ?? 15000,
      pingIntervalMs: options.pingIntervalMs ?? 30000,
      backoffBaseMs: options.backoffBaseMs ?? 1000,
      backoffMaxMs: options.backoffMaxMs ?? 30000,
      unavailableAfter: options.unavailableAfter ?? 5,
      now: options.now ?? (() => Date.now()),
    };
    this.st = { state: "idle", provider: this.name, since: this.opts.now(), lastMessageAt: null, reconnectAttempts: 0, lastError: null };
  }

  // ---------- status ----------

  status(): FeedStatus {
    return { ...this.st };
  }

  onStatus(listener: (s: FeedStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private setStatus(patch: Partial<FeedStatus>) {
    const changed = patch.state !== undefined && patch.state !== this.st.state;
    this.st = { ...this.st, ...patch, ...(changed ? { since: this.opts.now() } : {}) };
    for (const l of this.statusListeners) l(this.status());
  }

  // ---------- connection ----------

  /** Opens the connection (idempotent). Resolves when open. */
  connect(): Promise<void> {
    this.closedByUser = false;
    if (this.ws && this.ws.readyState === OPEN) return Promise.resolve();
    const p = new Promise<void>((resolve, reject) => this.openWaiters.push({ resolve, reject }));
    if (!this.ws || this.st.state === "closed" || this.st.state === "idle") this.open();
    return p;
  }

  private open() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.setStatus({ state: this.st.reconnectAttempts > 0 ? (this.st.state === "unavailable" ? "unavailable" : "reconnecting") : "connecting" });
    let ws: WebSocketLike;
    try {
      ws = new this.opts.WebSocketImpl(this.opts.url);
    } catch (e) {
      this.handleDrop(e instanceof Error ? e.message : String(e));
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.setStatus({ state: "connected", reconnectAttempts: 0, lastError: null });
      this.startPing();
      for (const w of this.openWaiters.splice(0)) w.resolve();
      this.resubscribeAll();
    };
    ws.onmessage = (ev) => this.handleMessage(ev.data);
    // Some runtimes (e.g. Node's built-in WebSocket) fire only "error", not
    // "close", when the connection cannot be established; treat either as a
    // drop, exactly once per socket.
    let finished = false;
    const finish = (reason: string) => {
      if (finished || this.ws !== ws) return;
      finished = true;
      this.stopPing();
      this.ws = null;
      if (this.closedByUser) {
        this.setStatus({ state: "closed" });
        return;
      }
      this.handleDrop(reason);
    };
    ws.onerror = () => {
      if (ws.readyState !== OPEN) finish("Could not connect to the Deriv feed");
    };
    ws.onclose = () => finish("Connection closed");
  }

  private handleDrop(reason: string) {
    const attempts = this.st.reconnectAttempts + 1;
    const unavailable = attempts >= this.opts.unavailableAfter;
    this.setStatus({ state: unavailable ? "unavailable" : "reconnecting", reconnectAttempts: attempts, lastError: reason });
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ProviderError(`Connection lost: ${reason}`, "disconnected"));
      this.pending.delete(id);
    }
    for (const s of this.subs.values()) s.subscriptionId = null;
    if (unavailable) for (const w of this.openWaiters.splice(0)) w.reject(new ProviderError("Deriv feed unavailable", "unavailable"));
    const delay = Math.min(this.opts.backoffMaxMs, this.opts.backoffBaseMs * 2 ** (attempts - 1));
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  private startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.request({ ping: 1 }).catch(() => {
        /* a failed ping surfaces through onclose */
      });
    }, this.opts.pingIntervalMs);
  }

  private stopPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  close() {
    this.closedByUser = true;
    this.stopPing();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ProviderError("Client closed", "closed"));
    }
    this.pending.clear();
    if (this.ws) this.ws.close();
    else this.setStatus({ state: "closed" });
  }

  // ---------- messaging ----------

  private handleMessage(data: unknown) {
    let msg: DerivMessage;
    try {
      msg = JSON.parse(typeof data === "string" ? data : String(data)) as DerivMessage;
    } catch {
      return;
    }
    this.st.lastMessageAt = this.opts.now();

    if (msg.msg_type === "tick" && msg.tick && msg.req_id === undefined) {
      this.dispatchTick(msg);
      return;
    }
    if (msg.req_id !== undefined && this.pending.has(msg.req_id)) {
      const p = this.pending.get(msg.req_id)!;
      this.pending.delete(msg.req_id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new ProviderError(msg.error.message ?? "Deriv error", msg.error.code ?? "error"));
      else p.resolve(msg);
      // The first tick of a subscription also carries data.
      if (msg.msg_type === "tick" && msg.tick) this.dispatchTick(msg);
      return;
    }
    if (msg.msg_type === "tick" && msg.tick) this.dispatchTick(msg);
  }

  private dispatchTick(msg: DerivMessage) {
    const t = msg.tick!;
    if (!t.symbol || !Number.isFinite(t.quote) || !Number.isFinite(t.epoch)) return;
    const sub = this.subs.get(t.symbol);
    if (!sub) return;
    if (msg.subscription?.id) sub.subscriptionId = msg.subscription.id;
    const tick: Tick = { symbol: t.symbol, epoch: t.epoch!, quote: t.quote! };
    if (Number.isFinite(t.bid)) tick.bid = t.bid;
    if (Number.isFinite(t.ask)) tick.ask = t.ask;
    for (const l of sub.listeners) l(tick);
  }

  /** Sends a request and waits for the matching response. */
  async request(payload: Record<string, unknown>): Promise<DerivMessage> {
    // Fail fast instead of queueing behind a feed known to be down.
    if (this.st.state === "unavailable" && (!this.ws || this.ws.readyState !== OPEN)) {
      throw new ProviderError(`Deriv feed unavailable: ${this.st.lastError ?? "no connection"}`, "unavailable");
    }
    await this.connect();
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) throw new ProviderError("Not connected", "disconnected");
    const req_id = ++this.reqId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(req_id);
        reject(new ProviderError("Request timed out", "timeout"));
      }, this.opts.requestTimeoutMs);
      this.pending.set(req_id, { resolve, reject, timer });
      ws.send(JSON.stringify({ ...payload, req_id }));
    });
  }

  // ---------- market data ----------

  /**
   * Read-only research calls. Only these names are accepted, so this can
   * never be used to send an order or touch an account.
   */
  async research(call: "contracts_for" | "trading_times", arg: string): Promise<Record<string, unknown>> {
    if (call !== "contracts_for" && call !== "trading_times") throw new Error("Not a read-only research call");
    const msg = (await this.request({ [call]: arg })) as unknown as Record<string, unknown>;
    return msg;
  }

  /** Raw active_symbols items, for diagnostics and research (no trading data). */
  async rawActiveSymbols(mode: "brief" | "full" = "brief"): Promise<Array<Record<string, unknown>>> {
    const msg = await this.request({ active_symbols: mode });
    return (msg.active_symbols ?? []) as Array<Record<string, unknown>>;
  }

  async discoverInstruments(): Promise<DiscoveredInstrument[]> {
    const msg = await this.request({ active_symbols: "brief" });
    return classifyActiveSymbols(msg.active_symbols ?? []);
  }

  async getTicks(symbol: string, opts: { count?: number; end?: number } = {}): Promise<Tick[]> {
    const msg = await this.request({
      ticks_history: symbol,
      style: "ticks",
      end: opts.end ? String(opts.end) : "latest",
      count: Math.min(opts.count ?? 1000, MAX_COUNT),
    });
    const prices = msg.history?.prices ?? [];
    const times = msg.history?.times ?? [];
    const n = Math.min(prices.length, times.length);
    const out: Tick[] = [];
    for (let i = 0; i < n; i++) {
      const quote = Number(prices[i]);
      const epoch = Number(times[i]);
      if (Number.isFinite(quote) && Number.isFinite(epoch)) out.push({ symbol, epoch, quote });
    }
    return out;
  }

  private async nativeCandles(symbol: string, granularity: number, count: number, end?: number): Promise<{ candles: Candle[]; decimals: number | null }> {
    const msg = await this.request({
      ticks_history: symbol,
      style: "candles",
      granularity,
      end: end ? String(end) : "latest",
      count: Math.min(count, MAX_COUNT),
    });
    const candles = (msg.candles ?? []).map((c) => ({
      time: Number(c.epoch),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      complete: true,
    }));
    return { candles, decimals: typeof msg.pip_size === "number" ? msg.pip_size : null };
  }

  async getCandles(symbol: string, timeframe: string, opts: { count?: number; end?: number } = {}): Promise<CandleSeries> {
    if (!isSupportedTimeframe(timeframe)) throw new ProviderError(`Unsupported timeframe ${timeframe}`, "bad_timeframe");
    const count = Math.max(1, Math.min(opts.count ?? 300, MAX_COUNT));
    const now = Math.floor(this.opts.now() / 1000);

    if (isNative(timeframe)) {
      const g = granularityOf(timeframe);
      const { candles, decimals } = await this.nativeCandles(symbol, g, count, opts.end);
      const { candles: clean, report } = validateCandles(candles, g, { forexWeekends: symbol.startsWith("frx") });
      return {
        symbol,
        timeframe,
        kind: "historical",
        decimals: decimals ?? 5,
        candles: markCompleteness(clean, g, now),
        fetchedAt: this.opts.now(),
        validation: report,
      };
    }

    // Weekly / monthly: aggregate from daily candles.
    const daysNeeded = Math.min(MAX_COUNT, count * (timeframe === "W" ? 7 : 31) + 31);
    const { candles: daily, decimals } = await this.nativeCandles(symbol, 86400, daysNeeded, opts.end);
    const { candles: cleanDaily, report } = validateCandles(daily, 86400, { forexWeekends: symbol.startsWith("frx") });
    const marked = markCompleteness(cleanDaily, 86400, now);
    const agg = aggregatedFrom(marked, timeframe, now).slice(-count);
    return { symbol, timeframe, kind: "aggregated", decimals: decimals ?? 5, candles: agg, fetchedAt: this.opts.now(), validation: report };
  }

  subscribeTicks(symbol: string, onTick: (t: Tick) => void): () => void {
    let sub = this.subs.get(symbol);
    if (!sub) {
      sub = { symbol, listeners: new Set(), subscriptionId: null, inFlight: false };
      this.subs.set(symbol, sub);
      this.sendSubscribe(sub);
    }
    sub.listeners.add(onTick);
    return () => {
      const s = this.subs.get(symbol);
      if (!s) return;
      s.listeners.delete(onTick);
      if (s.listeners.size === 0) {
        this.subs.delete(symbol);
        if (s.subscriptionId) this.request({ forget: s.subscriptionId }).catch(() => undefined);
      }
    };
  }

  private sendSubscribe(sub: TickSub) {
    if (sub.inFlight || sub.subscriptionId) return;
    sub.inFlight = true;
    this.request({ ticks: sub.symbol, subscribe: 1 })
      .then((msg) => {
        if (msg.subscription?.id) sub.subscriptionId = msg.subscription.id;
      })
      .catch((e: Error) => this.setStatus({ lastError: `Subscribe ${sub.symbol}: ${e.message}` }))
      .finally(() => {
        sub.inFlight = false;
      });
  }

  /** After a reconnect, restore every subscription that is not already pending. */
  private resubscribeAll() {
    for (const sub of this.subs.values()) this.sendSubscribe(sub);
  }

  /** Seconds per bar for a timeframe (exposed for callers). */
  static secondsPerBar(tf: string): number {
    return nominalSeconds(tf);
  }
}
