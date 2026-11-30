import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { DerivClient } from "@ict/market-data";
import { startMockDeriv, type MockDeriv } from "@ict/market-data/testing";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";

const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

const NOW = 1_800_100_000;

describe("Deriv Stage G: synthetic backtests on tick data", () => {
  let server: MockDeriv;
  let provider: DerivClient;
  let app: ReturnType<typeof buildApp>;
  let cookie = "";

  // Two-second ticks for 40 days (candles for the analysis windows come from the same series).
  const hist: Array<[number, number]> = [];
  let p = 1000;
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let e = NOW - 40 * 86400; e <= NOW; e += 2) {
    p += (rnd() - 0.5) * (e > NOW - 86400 ? 0.9 : 0.5);
    hist.push([e, Math.round(p * 1000) / 1000]);
  }
  const candles = (g: number, end: number, count: number) => {
    const out: Array<{ epoch: number; open: number; high: number; low: number; close: number }> = [];
    for (const [e, q] of hist) {
      if (e > end) break;
      const b = e - (e % g);
      const l = out[out.length - 1];
      if (!l || l.epoch !== b) out.push({ epoch: b, open: q, high: q, low: q, close: q });
      else {
        l.high = Math.max(l.high, q);
        l.low = Math.min(l.low, q);
        l.close = q;
      }
    }
    return out.slice(-count);
  };

  beforeAll(async () => {
    server = await startMockDeriv(0, { endEpoch: () => NOW, tickHistory: () => hist, historyPageCap: 2000, candles, spot: () => hist.at(-1)![1] });
    provider = new DerivClient({ url: server.url, now: () => NOW * 1000 });
    const auth = { adminEmail: "a@example.com", adminPasswordHash: await hash("a long enough passphrase", { algorithm: 2 }), sessionSecret: "s".repeat(40) };
    app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", fetch: offline, now: () => NOW * 1000, tickPageDelayMs: 0 });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: "a long enough passphrase" } });
    cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    await app.inject({ method: "GET", url: "/instruments?market=deriv&refresh=1", headers: { cookie } });
  });
  afterAll(async () => {
    provider.close();
    await server.close();
  });

  it("simulates each contract on real ticks and reports results by volatility regime", async () => {
    const start = await app.inject({ method: "POST", url: "/backtests", headers: { cookie }, payload: { symbol: "R_75", days: 1, models: ["structure-continuation", "sweep-mss", "ob-retest", "ote"] } });
    expect(start.statusCode).toBe(200);
    const id = start.json().id;
    let run: Record<string, unknown> & { status: string; report?: Record<string, unknown>; error?: string } = { status: "queued" };
    for (let i = 0; i < 600 && !["done", "failed"].includes(run.status); i++) {
      await new Promise((r) => setTimeout(r, 50));
      run = (await app.inject({ method: "GET", url: `/backtests/${id}`, headers: { cookie } })).json();
    }
    expect(run.error ?? null).toBeNull();
    expect(run.status).toBe("done");
    const report = run.report as { execution: string; byRegime: Array<{ key: string }>; byModel: Array<{ modelId: string }>; outcomes: Record<string, number>; contract: { avgCommissionR: number | null } };
    expect(report.execution).toBe("ticks");
    expect(report.byModel.map((m) => m.modelId)).toEqual(["structure-continuation", "sweep-mss", "ob-retest", "ote"]);
    expect(Object.keys(report.outcomes)).toContain("stop-out");
    expect((run.notes as string[]).join(" ")).toMatch(/real ticks/);
    expect((run.notes as string[]).join(" ")).toMatch(/Ticks tested: [\d,]+/);
    // Validations from a tick run are recorded as such.
    const vals = (await app.inject({ method: "GET", url: "/validations?symbol=R_75", headers: { cookie } })).json().validations as Array<{ detail: { execution?: string } }>;
    expect(vals.length).toBe(4);
    expect(vals.every((v) => v.detail.execution === "ticks")).toBe(true);
    // Nothing was ever bought.
    expect(server.received.some((m) => "buy" in m)).toBe(false);
  }, 60_000);

  it("validates the number of days", async () => {
    const r = await app.inject({ method: "POST", url: "/backtests", headers: { cookie }, payload: { symbol: "R_75", days: 9, models: ["ote"] } });
    expect(r.statusCode).toBe(400);
  });
});
