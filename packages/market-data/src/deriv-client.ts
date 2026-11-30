import { aggregatedFrom } from "./series";
import { ticksToCandles } from "./aggregate";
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
  type TickRange,
  type TickRangeOptions,
  type TickStreamGap,
  type TickSubscriptionHealth,
  type MultiplierContractSpec,
} from "./types";
import { anchoredTickBars, cleanTicks, medianInterval, parseTickTimeframe, tickBarBlockSec } from "./ticks";
import { parseTradingTimes, type TradingHours } from "./trading-times";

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
  /** A live subscription silent for this long is re-subscribed (default 60 s). */
  staleTickMs?: number;
  /** Most ticks fetched to fill one reconnect gap (default 5,000). */
  backfillMaxTicks?: number;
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
  lastEpoch: number | null;
  lastTickAt: number | null;
  /** While history is being fetched after a reconnect, live ticks wait here. */
  backfilling: boolean;
  queue: Tick[];
  resubscribes: number;
  /** Earliest time the watchdog may re-subscribe again (doubles per try). */
  nextStaleCheck: number;
  staleTries: number;
  backfilledTicks: number;
  lastGap: TickStreamGap | null;
}

const OPEN = 1;
const MAX_COUNT = 5000;
const MAX_RANGE_TICKS = 50_000;
/** Tick-built bars read at most this many ticks (about 10 requests)... */
const TICK_CANDLE_MAX_TICKS = 20_000;
/** ...except 1000-tick bars, whose 6-hour blocks need up to ~43,000 ticks on 1 s indices. */
const TICK_CANDLE_MAX_TICKS_LARGE = 45_000;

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
  private gapListeners = new Set<(g: TickStreamGap) => void>();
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
      staleTickMs: options.staleTickMs ?? 60000,
      backfillMaxTicks: options.backfillMaxTicks ?? 5000,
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
      this.checkStaleSubscriptions();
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
    this.deliver(sub, tick);
  }

  /** Live ticks wait while a reconnect gap is being filled, then follow in order. */
  private deliver(sub: TickSub, tick: Tick) {
    if (sub.backfilling) {
      sub.queue.push(tick);
      if (sub.queue.length > 10_000) sub.queue.shift();
      return;
    }
    this.emit(sub, tick);
  }

  /** Sends a tick once: anything at or before the last delivered epoch is dropped. */
  private emit(sub: TickSub, tick: Tick) {
    if (sub.lastEpoch !== null && tick.epoch <= sub.lastEpoch) return;
    sub.lastEpoch = tick.epoch;
    sub.lastTickAt = this.opts.now();
    if (!tick.backfill) sub.staleTries = 0;
    for (const l of sub.listeners) l(tick);
  }

  private reportGap(sub: TickSub, gap: TickStreamGap) {
    sub.lastGap = gap;
    for (const l of this.gapListeners) l(gap);
  }

  /**
   * Fills the ticks missed while disconnected from tick history, then
   * releases the live ticks that arrived meanwhile. Anything that cannot be
   * recovered is reported as a gap, never filled in.
   */
  private async backfill(sub: TickSub) {
    if (sub.backfilling || sub.lastEpoch === null) return;
    sub.backfilling = true;
    const from = sub.lastEpoch;
    try {
      const r = await this.fetchTickPages(sub.symbol, { start: from + 1, maxTicks: this.opts.backfillMaxTicks });
      const fresh = cleanTicks(r.ticks).ticks.filter((t) => t.epoch > from);
      if (r.truncated && fresh.length) {
        this.reportGap(sub, { symbol: sub.symbol, from, to: fresh[0]!.epoch, reason: "backfill-limit", detail: `More than ${this.opts.backfillMaxTicks} ticks were missed; the oldest could not be recovered.` });
      }
      for (const t of fresh) {
        this.emit(sub, { ...t, backfill: true });
        sub.backfilledTicks++;
      }
    } catch (e) {
      const next = sub.queue[0]?.epoch ?? from;
      this.reportGap(sub, { symbol: sub.symbol, from, to: next, reason: "backfill-failed", detail: e instanceof Error ? e.message : String(e) });
    } finally {
      sub.backfilling = false;
      for (const t of sub.queue.splice(0)) this.emit(sub, t);
    }
  }

  /**
   * Watchdog, run with each ping: a subscription silent for staleTickMs is
   * forgotten and re-subscribed, with missed ticks backfilled. Retries back
   * off (doubling, up to 15 minutes) so a closed market is not hammered.
   * Returns the symbols re-subscribed.
   */
  checkStaleSubscriptions(): string[] {
    const now = this.opts.now();
    const out: string[] = [];
    if (this.st.state !== "connected") return out;
    for (const sub of this.subs.values()) {
      if (!sub.subscriptionId || sub.backfilling || sub.inFlight) continue;
      const last = sub.lastTickAt ?? sub.nextStaleCheck;
      if (now - last < this.opts.staleTickMs || now < sub.nextStaleCheck) continue;
      sub.staleTries++;
      sub.resubscribes++;
      sub.nextStaleCheck = now + Math.min(15 * 60_000, this.opts.staleTickMs * 2 ** sub.staleTries);
      const id = sub.subscriptionId;
      sub.subscriptionId = null;
      this.request({ forget: id }).catch(() => undefined);
      void this.backfill(sub);
      this.sendSubscribe(sub);
      out.push(sub.symbol);
    }
    return out;
  }

  onTickGap(listener: (g: TickStreamGap) => void): () => void {
    this.gapListeners.add(listener);
    return () => this.gapListeners.delete(listener);
  }

  tickHealth(): TickSubscriptionHealth[] {
    const now = this.opts.now();
    return [...this.subs.values()].map((s) => ({
      symbol: s.symbol,
      lastEpoch: s.lastEpoch,
      ageSec: s.lastTickAt === null ? null : Math.round((now - s.lastTickAt) / 1000),
      resubscribes: s.resubscribes,
      backfilledTicks: s.backfilledTicks,
      lastGap: s.lastGap,
    }));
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

  /** Multiplier terms from contracts_for (public). Null when the index offers no multipliers. */
  async getMultiplierSpec(symbol: string): Promise<MultiplierContractSpec | null> {
    const msg = (await this.request({ contracts_for: symbol })) as unknown as { contracts_for?: { available?: Array<Record<string, unknown>> } };
    const mult = (msg.contracts_for?.available ?? []).filter((x) => x.contract_type === "MULTUP" || x.contract_type === "MULTDOWN");
    if (!mult.length) return null;
    const nums = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isFinite(n) && n > 0) : []);
    const multipliers = [...new Set(mult.flatMap((x) => nums(x.multiplier_range)))].sort((a, b) => a - b);
    const pos = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
    const mins = mult.map((x) => pos(x.min_stake)).filter((n): n is number => n !== null);
    const maxs = mult.map((x) => pos(x.max_stake)).filter((n): n is number => n !== null);
    const defs = mult.map((x) => pos(x.default_stake)).filter((n): n is number => n !== null);
    if (!multipliers.length) return null;
    return {
      symbol,
      multipliers,
      minStake: mins.length ? Math.max(...mins) : null,
      maxStake: maxs.length ? Math.min(...maxs) : null,
      defaultStake: defs.length ? Math.max(...defs) : null,
      cancellation: [...new Set(mult.flatMap((x) => (Array.isArray(x.cancellation_range) ? x.cancellation_range.map(String) : [])))],
      types: [...new Set(mult.map((x) => x.contract_type as "MULTUP" | "MULTDOWN"))],
    };
  }

  /**
   * Price a contract WITHOUT buying it (Deriv's public `proposal` call).
   * Only these keys are passed through, `subscribe` is never set, and
   * there is no buy method anywhere in this client: it cannot trade.
   */
  async previewContract(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const ALLOWED = ["amount", "basis", "contract_type", "currency", "symbol", "underlying_symbol", "multiplier", "limit_order", "cancellation", "duration", "duration_unit"];
    const req: Record<string, unknown> = { proposal: 1 };
    for (const k of ALLOWED) if (params[k] !== undefined) req[k] = params[k];
    return (await this.request(req)) as unknown as Record<string, unknown>;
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

  private parseHistory(symbol: string, msg: DerivMessage): Tick[] {
    const prices = msg.history?.prices ?? [];
    const times = msg.history?.times ?? [];
    const out: Tick[] = [];
    for (let i = 0; i < Math.min(prices.length, times.length); i++) {
      const quote = Number(prices[i]);
      const epoch = Number(times[i]);
      if (Number.isFinite(quote) && Number.isFinite(epoch)) out.push({ symbol, epoch, quote });
    }
    return out.sort((a, b) => a.epoch - b.epoch);
  }

  /**
   * Pages through ticks_history. The live feed answers with at most about
   * 2,000 ticks per request (checked 2026-11-30), newest first, whatever
   * count is asked for, so a short page does not mean the range is done:
   * paging continues back from the oldest tick received until the start is
   * reached, a page comes back empty, or maxTicks (newest kept) is hit.
   */
  private async fetchTickPages(symbol: string, o: TickRangeOptions): Promise<{ ticks: Tick[]; decimals: number | null; pages: number; truncated: boolean }> {
    const cap = Math.max(1, Math.min(o.maxTicks ?? 20_000, MAX_RANGE_TICKS));
    let start = o.start;
    let end: number | "latest" = o.end ?? "latest";
    const all = new Map<number, Tick>();
    let pages = 0;
    let decimals: number | null = null;
    let truncated = false;
    const maxPages = Math.ceil(cap / 1000) + 2;
    while (pages < maxPages) {
      const want = Math.min(MAX_COUNT, cap - all.size);
      if (want <= 0) {
        truncated = true;
        break;
      }
      if (pages > 0 && o.pageDelayMs) await new Promise((r) => setTimeout(r, o.pageDelayMs));
      const req: Record<string, unknown> = { ticks_history: symbol, style: "ticks", end: String(end), count: want };
      if (start !== undefined) req.start = start;
      const msg = await this.request(req);
      pages++;
      if (typeof msg.pip_size === "number") decimals = msg.pip_size;
      const batch = this.parseHistory(symbol, msg).filter((t) => (start === undefined || t.epoch >= start) && (end === "latest" || t.epoch <= end));
      const before = all.size;
      for (const t of batch) all.set(t.epoch, t);
      if (!batch.length || all.size === before) break;
      const first = batch[0]!.epoch;
      const last = batch[batch.length - 1]!.epoch;
      if (start === undefined || first > start) {
        end = first - 1; // keep going back from the oldest tick received
        if (start !== undefined && end < start) break;
      } else if (batch.length === want && (end === "latest" || last < end)) {
        start = last + 1; // a provider that counts forward from start
      } else break;
    }
    if (all.size >= cap && o.start !== undefined) truncated = true;
    const ticks = [...all.values()].sort((a, b) => a.epoch - b.epoch).slice(-cap);
    return { ticks, decimals, pages, truncated: o.start !== undefined && truncated };
  }

  async getTickRange(symbol: string, opts: TickRangeOptions): Promise<TickRange> {
    const r = await this.fetchTickPages(symbol, opts);
    const { ticks, report } = cleanTicks(r.ticks, { isOpen: opts.isOpen });
    return { symbol, ticks, decimals: r.decimals, report, pages: r.pages, truncated: r.truncated };
  }

  async getTickCandles(symbol: string, timeframe: string, opts: { count?: number; isOpen?: (epoch: number) => boolean } = {}): Promise<CandleSeries> {
    const tf = parseTickTimeframe(timeframe);
    if (!tf) throw new ProviderError(`Unsupported tick timeframe ${timeframe}`, "bad_timeframe");
    const count = Math.max(1, Math.min(opts.count ?? 300, 1000));
    const now = Math.floor(this.opts.now() / 1000);
    let start: number;
    let maxTicks = TICK_CANDLE_MAX_TICKS;
    const block = tf.kind === "ticks" ? tickBarBlockSec(tf.n) : 0;
    if (tf.kind === "seconds") {
      start = now - (count + 1) * tf.seconds;
    } else {
      // Estimate the window from the instrument's own tick rate, then start
      // at a block boundary so the bars are the same on every fetch. The
      // boundary is the earliest one the tick limit can still cover in full.
      if (tf.n >= 1000) maxTicks = TICK_CANDLE_MAX_TICKS_LARGE;
      const sample = await this.getTicks(symbol, { count: 60 });
      const interval = medianInterval(sample.map((t) => t.epoch)) ?? 2;
      const span = Math.ceil(count * tf.n * interval * 1.1);
      const wanted = Math.floor((now - span) / block) * block;
      const affordable = Math.ceil((now - maxTicks * interval * 0.9) / block) * block;
      start = Math.min(Math.max(wanted, affordable), Math.floor(now / block) * block);
    }
    const range = await this.getTickRange(symbol, { start, maxTicks, isOpen: opts.isOpen });
    let ticks = range.ticks;
    if (tf.kind === "ticks" && range.truncated && ticks.length) {
      // The oldest ticks were cut: begin at the next whole block so counts stay exact.
      const firstBlock = Math.ceil(ticks[0]!.epoch / block) * block;
      ticks = ticks.filter((t) => t.epoch >= firstBlock);
    }
    const bars = (tf.kind === "seconds" ? ticksToCandles(ticks, tf.seconds, now) : anchoredTickBars(ticks, tf.n, now)).slice(-count);
    const r = range.report;
    return {
      symbol,
      timeframe,
      kind: "aggregated",
      decimals: range.decimals ?? 5,
      candles: bars,
      fetchedAt: this.opts.now(),
      validation: {
        ok: true,
        errors: [],
        warnings: r.gaps.map((g) => ({ index: -1, code: "gap", detail: `${g.reason === "closed" ? "Market closed" : "No ticks"} for ${g.seconds}s from ${new Date(g.from * 1000).toISOString()}` })),
        removed: r.invalid + r.duplicates + r.conflicts,
      },
      tickReport: r,
    };
  }

  async getTradingHours(): Promise<TradingHours> {
    const msg = await this.request({ trading_times: "today" });
    return parseTradingTimes(msg);
  }

  /**
   * Candle history, paged: the live feed answers with at most about 2,000
   * candles per request (checked 2026-11-30), so requests continue back
   * from the oldest candle received until `count` is reached or the feed
   * has no more.
   */
  private async nativeCandles(symbol: string, granularity: number, count: number, end?: number): Promise<{ candles: Candle[]; decimals: number | null }> {
    const byTime = new Map<number, Candle>();
    let decimals: number | null = null;
    let e: number | "latest" = end ?? "latest";
    const maxPages = Math.ceil(count / 1000) + 2;
    for (let page = 0; page < maxPages && byTime.size < count; page++) {
      const msg = await this.request({
        ticks_history: symbol,
        style: "candles",
        granularity,
        end: String(e),
        count: Math.min(count - byTime.size, MAX_COUNT),
      });
      if (typeof msg.pip_size === "number") decimals = msg.pip_size;
      const batch = (msg.candles ?? []).map((c) => ({
        time: Number(c.epoch),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        complete: true,
      }));
      const before = byTime.size;
      for (const c of batch) if (!byTime.has(c.time)) byTime.set(c.time, c);
      if (!batch.length || byTime.size === before) break;
      e = Math.min(...batch.map((c) => c.time)) - 1;
    }
    const candles = [...byTime.values()].sort((a, b) => a.time - b.time).slice(-count);
    return { candles, decimals };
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
      sub = {
        symbol,
        listeners: new Set(),
        subscriptionId: null,
        inFlight: false,
        lastEpoch: null,
        lastTickAt: null,
        backfilling: false,
        queue: [],
        resubscribes: 0,
        nextStaleCheck: this.opts.now(),
        staleTries: 0,
        backfilledTicks: 0,
        lastGap: null,
      };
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
    for (const sub of this.subs.values()) {
      sub.nextStaleCheck = this.opts.now();
      sub.lastTickAt = null;
      if (sub.lastEpoch !== null) void this.backfill(sub);
      this.sendSubscribe(sub);
    }
  }

  /** Seconds per bar for a timeframe (exposed for callers). */
  static secondsPerBar(tf: string): number {
    return nominalSeconds(tf);
  }
}
