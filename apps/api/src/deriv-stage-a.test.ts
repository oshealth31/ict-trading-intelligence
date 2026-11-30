import { describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { classifyActiveSymbols, type DiscoveredInstrument, type MarketDataProvider, type RawActiveSymbol } from "@ict/market-data";
import fixture from "../../../packages/market-data/src/fixtures/active-symbols-2026-11-30.json";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";

const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

/** Provider whose catalogue the test can change between refreshes. */
function fakeProvider(initial: DiscoveredInstrument[]) {
  const state = { list: initial, fail: false };
  const provider = {
    discoverInstruments: async () => {
      if (state.fail) throw new Error("feed down");
      return state.list;
    },
  } as unknown as MarketDataProvider;
  return { provider, state };
}

describe("Deriv Stage A: dynamic synthetic catalogue", () => {
  const live = classifyActiveSymbols(fixture.active_symbols as RawActiveSymbol[]);

  const setup = async () => {
    const auth = { adminEmail: "a@example.com", adminPasswordHash: await hash("a long enough passphrase", { algorithm: 2 }), sessionSecret: "s".repeat(40) };
    const { provider, state } = fakeProvider(live);
    const app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", fetch: offline, instrumentsMaxAgeMs: 0 });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: "a long enough passphrase" } });
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie } });
    return { app, state, get };
  };

  it("requires a session", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/instruments/catalogue" })).statusCode).toBe(401);
  });

  it("groups the discovered synthetics by family and records a baseline without a change report", async () => {
    const { get } = await setup();
    expect((await get("/instruments?market=deriv&refresh=1")).json().instruments).toHaveLength(52);
    const c = (await get("/instruments/catalogue")).json();
    expect(c.total).toBe(52);
    expect(c.source).toMatch(/active_symbols/);
    expect(c.families.find((f: { family: string }) => f.family === "boom-crash").count).toBe(20);
    expect(c.unclassified).toEqual([]);
    expect(c.notOffered).toContain("DEX Indices");
    expect(c.lastChange).toBeNull();
  });

  it("keeps a delisted instrument as unlisted, hides it from the picker and reports the change", async () => {
    const { state, get } = await setup();
    await get("/instruments?market=deriv&refresh=1");
    state.list = live.filter((i) => i.apiSymbol !== "JD10").map((i) => (i.apiSymbol === "R_75" ? { ...i, isSuspended: true } : i));
    const picker = (await get("/instruments?market=deriv&refresh=1")).json().instruments as DiscoveredInstrument[];
    expect(picker.some((i) => i.apiSymbol === "JD10")).toBe(false);
    expect((await get("/instruments?market=deriv&all=1")).json().instruments.some((i: DiscoveredInstrument) => i.apiSymbol === "JD10" && i.listed === false)).toBe(true);
    const c = (await get("/instruments/catalogue")).json();
    expect(c.unlisted).toEqual([{ apiSymbol: "JD10", name: "Jump 10 Index" }]);
    expect(c.lastChange.changes).toEqual({ added: [], removed: ["JD10"], suspended: ["R_75"], resumed: [] });
    expect(c.families.find((f: { family: string }) => f.family === "volatility").suspended).toBe(1);
  });

  it("keeps the stored list and says so when the feed is down", async () => {
    const { state, get } = await setup();
    await get("/instruments?market=deriv&refresh=1");
    state.fail = true;
    const r = (await get("/instruments?market=deriv&refresh=1")).json();
    expect(r.source).toBe("stored");
    expect(r.warning).toMatch(/feed down/);
    expect(r.instruments).toHaveLength(52);
  });

  it("never wipes the list when the feed returns nothing", async () => {
    const { state, get } = await setup();
    await get("/instruments?market=deriv&refresh=1");
    state.list = [];
    const r = (await get("/instruments?market=deriv&refresh=1")).json();
    expect(r.instruments).toHaveLength(52);
    expect(r.warning).toMatch(/empty/);
  });
});
