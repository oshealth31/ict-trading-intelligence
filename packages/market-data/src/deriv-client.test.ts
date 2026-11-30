import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DerivClient } from "./deriv-client";
import { startMockDeriv, type MockDeriv } from "./test-server";
import type { Tick } from "./types";

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("DerivClient against a mock of the documented API", () => {
  let server: MockDeriv;
  let client: DerivClient;

  beforeEach(async () => {
    server = await startMockDeriv();
    client = new DerivClient({ url: server.url, backoffBaseMs: 20, backoffMaxMs: 50, requestTimeoutMs: 1000, now: () => 1_800_000_030 * 1000 });
  });
  afterEach(async () => {
    client.close();
    await server.close();
  });

  it("connects and reports status", async () => {
    await client.connect();
    expect(client.status().state).toBe("connected");
  });

  it("discovers and classifies instruments", async () => {
    const list = await client.discoverInstruments();
    expect(list.map((i) => [i.apiSymbol, i.market, i.family])).toEqual([
      ["BOOM1000", "deriv", "boom-crash"],
      ["R_75", "deriv", "volatility"],
      ["frxEURUSD", "forex", null],
    ]);
  });

  it("fetches native candles as historical, validated, with the forming bar incomplete", async () => {
    const s = await client.getCandles("R_75", "1M", { count: 5 });
    expect(s.kind).toBe("historical");
    expect(s.candles).toHaveLength(5);
    expect(s.decimals).toBe(2);
    expect(s.validation.ok).toBe(true);
    expect(s.candles.at(-1)!.complete).toBe(false); // now is 30 s into the last bar
    expect(s.candles.at(-2)!.complete).toBe(true);
    expect(server.received.at(-1)).toMatchObject({ ticks_history: "R_75", style: "candles", granularity: 60, end: "latest", count: 5 });
  });

  it("builds weekly candles by aggregating daily ones and labels them aggregated", async () => {
    const s = await client.getCandles("frxEURUSD", "W", { count: 3 });
    expect(s.kind).toBe("aggregated");
    expect(s.candles.length).toBeLessThanOrEqual(3);
    expect(server.received.at(-1)).toMatchObject({ granularity: 86400 });
  });

  it("returns tick history", async () => {
    const ticks = await client.getTicks("R_75", { count: 4 });
    expect(ticks.map((t) => t.quote)).toEqual([50, 51, 52, 53]);
  });

  it("surfaces provider errors instead of returning data", async () => {
    await expect(client.getCandles("BAD", "1M")).rejects.toMatchObject({ code: "InvalidSymbol" });
  });

  it("rejects unsupported timeframes", async () => {
    await expect(client.getCandles("R_75", "7M")).rejects.toMatchObject({ code: "bad_timeframe" });
  });

  it("streams ticks to subscribers", async () => {
    const got: Tick[] = [];
    client.subscribeTicks("R_75", (t) => got.push(t));
    await waitFor(() => got.length >= 1);
    server.pushTick("R_75", 1_800_000_002, 41001.25);
    await waitFor(() => got.length >= 2);
    expect(got.map((t) => t.quote)).toEqual([41000.5, 41001.25]);
  });

  it("reconnects after a drop and resubscribes", async () => {
    const got: Tick[] = [];
    const states: string[] = [];
    client.onStatus((s) => states.push(s.state));
    client.subscribeTicks("R_75", (t) => got.push(t));
    await waitFor(() => got.length >= 1);
    server.dropAll();
    await waitFor(() => states.includes("reconnecting"));
    await waitFor(() => client.status().state === "connected" && server.received.filter((r) => r.ticks === "R_75").length >= 2);
    server.pushTick("R_75", 1_800_009_999, 41010);
    await waitFor(() => got.some((t) => t.quote === 41010));
    const subscribes = server.received.filter((r) => r.ticks === "R_75");
    expect(subscribes.length).toBe(2);
  });

  it("sends forget when the last listener unsubscribes", async () => {
    const got: Tick[] = [];
    const off = client.subscribeTicks("R_75", (t) => got.push(t));
    await waitFor(() => got.length >= 1);
    off();
    await waitFor(() => server.received.some((r) => typeof r.forget === "string"));
  });

  it("never sends trading requests", async () => {
    await client.discoverInstruments();
    await client.getCandles("R_75", "5M", { count: 2 });
    const tradingCalls = ["buy", "sell", "proposal", "authorize", "cancel", "contract_update"];
    for (const r of server.received) for (const k of tradingCalls) expect(r).not.toHaveProperty(k);
  });
});

describe("DerivClient when the feed cannot be reached", () => {
  it("reports unavailable after repeated failures and fails fast", async () => {
    const server = await startMockDeriv();
    const url = server.url;
    await server.close(); // nothing listening any more
    const client = new DerivClient({ url, backoffBaseMs: 5, backoffMaxMs: 10, unavailableAfter: 3 });
    const connecting = client.connect().catch((e: Error) => e);
    await waitFor(() => client.status().state === "unavailable");
    expect(await connecting).toBeInstanceOf(Error);
    await expect(client.getCandles("R_75", "1M")).rejects.toMatchObject({ code: "unavailable" });
    expect(client.status().lastError).toBeTruthy();
    client.close();
  });
});
