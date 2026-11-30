import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { DerivClient } from "@ict/market-data";
import { startMockDeriv, type MockDeriv } from "@ict/market-data/testing";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";

const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

describe("Deriv Stage F: contract-based risk for synthetic indices", () => {
  let server: MockDeriv;
  let provider: DerivClient;
  let app: ReturnType<typeof buildApp>;
  let cookie = "";

  beforeAll(async () => {
    server = await startMockDeriv(0, { spot: () => 1000 });
    provider = new DerivClient({ url: server.url });
    const auth = { adminEmail: "a@example.com", adminPasswordHash: await hash("a long enough passphrase", { algorithm: 2 }), sessionSecret: "s".repeat(40) };
    app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", fetch: offline });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: "a long enough passphrase" } });
    cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    await get("/instruments?market=deriv&refresh=1");
  });
  afterAll(async () => {
    provider.close();
    await server.close();
  });
  const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie } });
  const post = (url: string, payload: Record<string, unknown>) => app.inject({ method: "POST", url, headers: { cookie }, payload });

  it("reads multiplier terms from Deriv (contracts_for + a read-only quote)", async () => {
    const r = (await get("/synthetic/terms?symbol=R_75")).json();
    expect(r.MULTUP).toMatchObject({ multipliers: [50, 100, 200, 300, 500], minStake: 1, maxStake: 500, commissionPct: 0.029, stopOutPct: 100 });
    expect(r.source).toMatch(/read-only/);
    // Nothing was ever bought: only contracts_for and proposal went out.
    expect(server.received.some((m) => "buy" in m)).toBe(false);
  });

  it("sizes a multiplier so the loss at the stop is your planned risk, and checks it with Deriv's quote", async () => {
    const r = await post("/risk/size", { symbol: "R_75", entry: 1000, stop: 990, target: 1030 });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.market).toBe("deriv");
    expect(b.riskAmount).toBe(50); // 0.5% of 10,000
    const c = b.sizing.chosen;
    expect(b.sizing.contractType).toBe("MULTUP");
    expect(c.stopLossAmount).toBeCloseTo(50, 0);
    expect(c.stopFraction).toBeLessThanOrEqual(0.8);
    expect(c.worstCase).toBe(c.stake);
    expect(b.quote.stopDistance.deriv).toBeCloseTo(b.quote.stopDistance.plan, 3);
    expect(b.notes.join(" ")).toMatch(/open only when price is at the entry zone/);
    expect(b.evaluation.allowed).toBe(true);
  });

  it("uses the tighter sudden-move buffer on Boom/Crash and counts the full stake against your limits", async () => {
    // A 1% stop cannot stay within 50% of the way to the stop out at any multiplier offered (×50 is 51%).
    const wide = (await post("/risk/size", { symbol: "BOOM1000", entry: 1000, stop: 1010, target: 970 })).json();
    expect(wide.sizing.chosen).toBeNull();
    expect(wide.sizing.options.find((o: { multiplier: number }) => o.multiplier === 50).reason).toMatch(/sudden-move buffer/);
    const b = (await post("/risk/size", { symbol: "BOOM1000", entry: 1000, stop: 1002, target: 990 })).json();
    expect(b.family).toBe("boom-crash");
    expect(b.sizing.contractType).toBe("MULTDOWN");
    expect(b.sizing.chosen.stopFraction).toBeLessThanOrEqual(0.5);
    expect(b.notes.join(" ")).toMatch(/count the full stake/);
  });

  it("refuses when no multiplier fits rather than stretching the stop", async () => {
    const r = (await post("/risk/size", { symbol: "R_75", entry: 1000, stop: 999.99, target: 1001 })).json();
    expect(r.sizing.chosen).toBeNull();
    expect(r.evaluation.allowed).toBe(false);
  });

  it("logs and closes a synthetic trade with its contract, capping the loss at the stake", async () => {
    const t = (await post("/trades", { symbol: "R_75", direction: "long", stake: 10, multiplier: 100, entry: 1000, stop: 999 })).json();
    expect(t.market).toBe("deriv");
    expect(t.contract).toMatchObject({ type: "MULTUP", multiplier: 100, stake: 10, commission: 0.29, worstCase: 10 });
    expect(t.riskAmount).toBeCloseTo(1.29, 2); // 10 × 100 × 0.1% + 0.29
    const closed = (await post(`/trades/${t.id}/close`, { exit: 900 })).json();
    expect(closed.pnl).toBe(-10); // a 10% drop would be −100.29, capped at the stake
    const t2 = (await post("/trades", { symbol: "R_75", direction: "long", stake: 10, multiplier: 100, entry: 1000, stop: 990 })).json();
    expect((await post(`/trades/${t2.id}/close`, { exit: 1010, pnl: 0.69 })).json().pnl).toBe(0.69);
    expect((await post("/trades", { symbol: "R_75", direction: "long", stake: 10, multiplier: 7, entry: 1000, stop: 990 })).statusCode).toBeGreaterThanOrEqual(400);
  });

  it("only sizes in currencies Deriv accounts use", async () => {
    await app.inject({ method: "PUT", url: "/risk/profile", headers: { cookie }, payload: { accountCurrency: "JPY" } });
    const r = await post("/risk/size", { symbol: "R_75", entry: 1000, stop: 990 });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    expect(r.json().error).toMatch(/USD, EUR, GBP, AUD/);
    await app.inject({ method: "PUT", url: "/risk/profile", headers: { cookie }, payload: { accountCurrency: "USD" } });
  });

  it("hides contract sizing on study-only synthetic setups", async () => {
    const r = (await get("/setups?symbol=R_75")).json();
    for (const x of r.results) if (!x.recommendation.allowed) expect(x.risk?.contract).toBeUndefined();
  });
});
