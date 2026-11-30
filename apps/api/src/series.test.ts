import { describe, expect, it } from "vitest";
import { createSeriesLoader } from "./series";
import { createMemoryStore } from "./memory-store";
import type { MarketDataProvider } from "@ict/market-data";

function fakeProvider() {
  let calls = 0;
  const provider = {
    name: "fake",
    async getCandles(symbol: string, timeframe: string) {
      calls++;
      return { symbol, timeframe, kind: "historical", decimals: 2, candles: [{ time: 0, open: 1, high: 1, low: 1, close: 1, complete: true }] };
    },
  } as unknown as MarketDataProvider;
  return { provider, calls: () => calls };
}

describe("series loader: closed-bar cache", () => {
  it("keeps closed 4H bars until the next 4H close (at most 30 min), but ordinary reads for 20 s", async () => {
    let t = Date.UTC(2026, 10, 30, 11, 40, 0); // next 4H close at 12:00
    const f = fakeProvider();
    const load = createSeriesLoader(f.provider, createMemoryStore(), { now: () => t });
    await load("R_75", "4H", 300, { closedOnly: true });
    t += 15 * 60_000; // 11:55
    await load("R_75", "4H", 300, { closedOnly: true });
    expect(f.calls()).toBe(1);
    await load("R_75", "4H", 300); // a chart view wants the forming bar: 20 s rule
    expect(f.calls()).toBe(2);
    t = Date.UTC(2026, 10, 30, 12, 0, 3); // just after the 12:00 close
    await load("R_75", "4H", 300, { closedOnly: true });
    expect(f.calls()).toBe(3);
  });

  it("caps the wait at 30 minutes and honours a zero cache", async () => {
    let t = Date.UTC(2026, 10, 30, 1, 0, 0);
    const f = fakeProvider();
    const load = createSeriesLoader(f.provider, createMemoryStore(), { now: () => t });
    await load("R_75", "D", 300, { closedOnly: true });
    t += 31 * 60_000;
    await load("R_75", "D", 300, { closedOnly: true });
    expect(f.calls()).toBe(2);
    const g = fakeProvider();
    const noCache = createSeriesLoader(g.provider, createMemoryStore(), { cacheMs: 0, now: () => t });
    await noCache("R_75", "D", 300, { closedOnly: true });
    await noCache("R_75", "D", 300, { closedOnly: true });
    expect(g.calls()).toBe(2);
  });
});
