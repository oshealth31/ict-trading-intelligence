import { afterEach, describe, expect, it } from "vitest";
import { DerivClient } from "./deriv-client";
import { startMockDeriv, type MockDeriv } from "./test-server";
import type { Tick, TickStreamGap } from "./types";

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const T0 = 1_800_000_000;

describe("Deriv Stage B: tick history, refill and watchdog", () => {
  let server: MockDeriv;
  let client: DerivClient;
  afterEach(async () => {
    client?.close();
    await server?.close();
  });

  const setup = async (history: Array<[number, number]>, opts: Partial<ConstructorParameters<typeof DerivClient>[0]> = {}, nowSec = T0 + 100_000) => {
    server = await startMockDeriv(0, { tickHistory: () => history, historyPageCap: 2000 });
    let now = nowSec * 1000;
    client = new DerivClient({ url: server.url, backoffBaseMs: 20, backoffMaxMs: 50, requestTimeoutMs: 2000, now: () => now, ...opts });
    return { setNow: (s: number) => (now = s * 1000) };
  };

  it("pages back through tick history when the feed returns short pages (about 2,000), without duplicates", async () => {
    const history = Array.from({ length: 12_000 }, (_, i) => [T0 + i * 2, 100 + i] as [number, number]);
    await setup(history);
    const r = await client.getTickRange("R_75", { start: T0, maxTicks: 20_000 });
    expect(r.ticks).toHaveLength(12_000);
    expect(r.pages).toBe(6); // six pages of 2,000; the sixth reaches the start, so no extra request
    expect(r.truncated).toBe(false);
    expect(r.report.intervalSec).toBe(2);
    expect(r.report.gaps).toEqual([]);
    expect(new Set(r.ticks.map((t) => t.epoch)).size).toBe(12_000);
  });

  it("keeps the newest ticks and says so when the cap is hit", async () => {
    const history = Array.from({ length: 12_000 }, (_, i) => [T0 + i * 2, i] as [number, number]);
    await setup(history);
    const r = await client.getTickRange("R_75", { start: T0, maxTicks: 7_000 });
    expect(r.ticks).toHaveLength(7_000);
    expect(r.truncated).toBe(true);
    expect(r.ticks.at(-1)!.epoch).toBe(T0 + 11_999 * 2);
  });

  it("refills ticks missed during a disconnect, in order, then continues live", async () => {
    const history: Array<[number, number]> = [];
    await setup(history);
    const got: Tick[] = [];
    client.subscribeTicks("R_75", (t) => got.push(t));
    await waitFor(() => got.length === 1); // subscription's first tick at T0
    server.pushTick("R_75", T0 + 2, 2);
    await waitFor(() => got.length === 2);
    // Ticks that happen while we are offline:
    for (let e = T0 + 4; e <= T0 + 20; e += 2) history.push([e, e - T0]);
    server.dropAll();
    await waitFor(() => got.some((t) => t.epoch === T0 + 20));
    server.pushTick("R_75", T0 + 22, 22);
    await waitFor(() => got.some((t) => t.epoch === T0 + 22));
    const epochs = got.map((t) => t.epoch - T0);
    expect(epochs).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);
    expect(got.filter((t) => t.backfill).length).toBe(9);
    expect(client.tickHealth()[0]).toMatchObject({ symbol: "R_75", backfilledTicks: 9, lastGap: null });
  });

  it("reports a gap instead of inventing ticks when too many were missed", async () => {
    const history: Array<[number, number]> = [];
    await setup(history, { backfillMaxTicks: 5 });
    const gaps: TickStreamGap[] = [];
    client.onTickGap((g) => gaps.push(g));
    const got: Tick[] = [];
    client.subscribeTicks("R_75", (t) => got.push(t));
    await waitFor(() => got.length === 1);
    for (let e = T0 + 2; e <= T0 + 40; e += 2) history.push([e, 1]);
    server.dropAll();
    await waitFor(() => gaps.length === 1);
    expect(gaps[0]).toMatchObject({ symbol: "R_75", from: T0, to: T0 + 32, reason: "backfill-limit" });
    await waitFor(() => got.some((t) => t.epoch === T0 + 40));
    expect(got.filter((t) => t.backfill).map((t) => t.epoch - T0)).toEqual([32, 34, 36, 38, 40]);
  });

  it("re-subscribes a silent subscription and backs off on repeats", async () => {
    const { setNow } = await setup([], { staleTickMs: 60_000, pingIntervalMs: 3_600_000 }, T0);
    const got: Tick[] = [];
    client.subscribeTicks("R_75", (t) => got.push(t));
    await waitFor(() => got.length === 1 && client.tickHealth()[0]!.ageSec !== null);
    await waitFor(() => server.received.filter((r) => r.ticks === "R_75").length === 1);
    await new Promise((r) => setTimeout(r, 30)); // let the subscription id settle
    setNow(T0 + 30);
    expect(client.checkStaleSubscriptions()).toEqual([]);
    setNow(T0 + 61);
    expect(client.checkStaleSubscriptions()).toEqual(["R_75"]);
    await waitFor(() => server.received.filter((r) => r.ticks === "R_75").length === 2);
    await new Promise((r) => setTimeout(r, 30));
    setNow(T0 + 130); // silent again, but inside the back-off window (2 × 60 s)
    expect(client.checkStaleSubscriptions()).toEqual([]);
    setNow(T0 + 190);
    expect(client.checkStaleSubscriptions()).toEqual(["R_75"]);
    expect(client.tickHealth()[0]!.resubscribes).toBe(2);
  });

  it("builds seconds bars and tick bars from history, never a bar without ticks", async () => {
    const now = T0 + 100_000;
    // 2-second ticks for the last hour, with a 2-minute hole.
    const history: Array<[number, number]> = [];
    for (let e = now - 3600; e < now; e += 2) if (e < now - 1200 || e >= now - 1080) history.push([e, 1000 + (e % 97)]);
    await setup(history, {}, now);
    const s15 = await client.getTickCandles("R_75", "15S", { count: 300 });
    expect(s15.kind).toBe("aggregated");
    expect(s15.candles.every((c) => c.time % 15 === 0)).toBe(true);
    expect(s15.candles.some((c) => c.time > now - 1202 && c.time + 15 <= now - 1080)).toBe(false);
    expect(s15.tickReport!.gaps).toHaveLength(1);
    expect(s15.validation.warnings[0]!.detail).toMatch(/No ticks for 122s/);
    expect(s15.candles.at(-1)!.complete).toBe(false);
    const t50 = await client.getTickCandles("R_75", "50T", { count: 20 });
    expect(t50.candles).toHaveLength(20);
    expect(t50.candles.slice(0, -1).every((c) => c.complete)).toBe(true);
  });

  it("returns the bars asked for on a fast index just after a block boundary", async () => {
    const boundary = Math.floor((T0 + 200_000) / 3600) * 3600;
    const now = boundary + 120;
    const history: Array<[number, number]> = [];
    for (let e = now - 12 * 3600; e < now; e++) history.push([e, 100 + (e % 13)]);
    await setup(history, {}, now);
    const s = await client.getTickCandles("1HZ75V", "100T", { count: 50 });
    expect(s.candles).toHaveLength(50);
    // Each bar starts on the 1-hour grid count: bars of one hour never straddle a boundary.
    const starts = s.candles.filter((c) => c.time % 3600 === 0).length;
    expect(starts).toBeGreaterThanOrEqual(1);
  });

  it("pages candle history past the feed's ~2,000-per-request limit", async () => {
    await setup([]);
    const before = server.received.length;
    const s = await client.getCandles("R_75", "5M", { count: 5000 });
    expect(s.candles).toHaveLength(5000);
    expect(server.received.slice(before).filter((m) => m.style === "candles")).toHaveLength(3);
    for (let i = 1; i < s.candles.length; i++) expect(s.candles[i]!.time - s.candles[i - 1]!.time).toBe(300);
  });

  it("reads trading hours", async () => {
    server = await startMockDeriv(0, {
      tradingTimes: { markets: [{ name: "Derived", submarkets: [{ name: "Forex Basket", symbols: [{ name: "EUR Basket", underlying_symbol: "WLDEUR", times: { open: ["00:00:00"], close: ["23:59:59"] }, trading_days: ["Mon", "Tue", "Wed", "Thu", "Fri"] }] }] }] },
    });
    client = new DerivClient({ url: server.url });
    const h = await client.getTradingHours();
    expect(h.WLDEUR!.days).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
  });
});
