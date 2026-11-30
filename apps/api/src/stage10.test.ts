import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { DerivClient } from "@ict/market-data";
import { startMockDeriv, type MockDeriv } from "@ict/market-data/testing";
import { buildApp } from "./app";
import { createMemoryStore } from "./memory-store";
import { passwordProblem, type AuthConfig } from "./auth";

const PASSWORD = "correct horse battery staple";
const NEW = "a brand new long passphrase";
const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

describe("Stage 10 hardening", () => {
  let server: MockDeriv;
  let provider: DerivClient;
  let auth: AuthConfig;

  beforeAll(async () => {
    server = await startMockDeriv();
    provider = new DerivClient({ url: server.url, now: () => 1_800_000_030_000 });
    auth = { adminEmail: "admin@example.com", adminPasswordHash: await hash(PASSWORD, { algorithm: 2 }), sessionSecret: "h".repeat(40) };
  });
  afterAll(async () => {
    provider.close();
    await server.close();
  });

  const login = async (app: ReturnType<typeof buildApp>, password: string, ip = "10.0.0.1") => {
    const r = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "admin@example.com", password }, remoteAddress: ip });
    return { status: r.statusCode, cookie: String(r.headers["set-cookie"] ?? "").split(";")[0]! };
  };

  it("rejects weak passwords", () => {
    expect(passwordProblem("short")).toMatch(/12/);
    expect(passwordProblem("aaaaaaaaaaaaaaa")).toMatch(/repeat/);
    expect(passwordProblem("a perfectly fine passphrase")).toBeNull();
  });

  it("changes the password, keeps this browser signed in and signs out every other session", async () => {
    const store = createMemoryStore();
    const app = buildApp({ provider, store, auth, storeKind: "memory", fetch: offline });
    const a = await login(app, PASSWORD);
    const b = await login(app, PASSWORD, "10.0.0.2");
    expect(a.status).toBe(200);

    const wrong = await app.inject({ method: "POST", url: "/auth/password", headers: { cookie: a.cookie }, payload: { current: "nope nope nope", next: NEW } });
    expect(wrong.statusCode).toBe(400);
    const weak = await app.inject({ method: "POST", url: "/auth/password", headers: { cookie: a.cookie }, payload: { current: PASSWORD, next: "short" } });
    expect(weak.json().error).toMatch(/12/);

    const ok = await app.inject({ method: "POST", url: "/auth/password", headers: { cookie: a.cookie }, payload: { current: PASSWORD, next: NEW } });
    expect(ok.statusCode).toBe(200);
    const fresh = String(ok.headers["set-cookie"]).split(";")[0]!;
    expect((await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: fresh } })).statusCode).toBe(200);
    // Both old sessions are now invalid.
    expect((await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: a.cookie } })).statusCode).toBe(401);
    const other = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: b.cookie } });
    expect(other.json().error).toMatch(/password was changed/);
    // Old password no longer works; the new one does, and survives a restart (stored, not in memory only).
    expect((await login(app, PASSWORD, "10.0.0.3")).status).toBe(401);
    expect((await login(app, NEW, "10.0.0.4")).status).toBe(200);
    await app.close();
    const restarted = buildApp({ provider, store, auth, storeKind: "memory", fetch: offline });
    expect((await login(restarted, NEW, "10.0.0.5")).status).toBe(200);
    expect((await login(restarted, PASSWORD, "10.0.0.6")).status).toBe(401);
    await restarted.close();
  });

  it("ignores client-supplied forwarding addresses before the trusted proxy's entry", async () => {
    const app = buildApp({ provider, store: createMemoryStore(), auth, storeKind: "memory", fetch: offline });
    const store = createMemoryStore();
    const seen: unknown[] = [];
    store.audit = async (_a, _e, d) => void seen.push(d);
    const app2 = buildApp({ provider, store, auth, storeKind: "memory", fetch: offline });
    await app2.inject({ method: "POST", url: "/auth/login", payload: { email: "x@example.com", password: "wrong password" }, headers: { "x-forwarded-for": "203.0.113.9, 198.51.100.7" }, remoteAddress: "127.0.0.1" });
    expect(seen[0]).toEqual({ ip: "198.51.100.7" });
    // A request that does not come through the local proxy keeps its own address.
    await app2.inject({ method: "POST", url: "/auth/login", payload: { email: "x@example.com", password: "wrong password" }, headers: { "x-forwarded-for": "203.0.113.9" }, remoteAddress: "192.0.2.50" });
    expect(seen[1]).toEqual({ ip: "192.0.2.50" });
    await app.close();
    await app2.close();
  });

  it("runs the start-up self-check against the feed without exposing secrets", async () => {
    const live = await startMockDeriv(0, { endEpoch: () => 1_800_000_000 });
    const p = new DerivClient({ url: live.url, now: () => 1_800_000_030_000 });
    const app = buildApp({ provider: p, store: createMemoryStore(), auth, storeKind: "memory", fetch: offline });
    const r = (await (app as unknown as { selfCheck: () => Promise<Record<string, unknown>> }).selfCheck()) as Record<string, { error?: string } & Record<string, unknown>>;
    expect(r.instruments!.error).toBeUndefined();
    expect(r["candles frxEURUSD 5M"]!.closed).toBeGreaterThan(0);
    expect(r["setups frxEURUSD"]!.ok).toBe(true);
    expect((r.calendar!.sources as string[]).join(" ")).toMatch(/central-banks:schedule/);
    expect(JSON.stringify(r)).not.toMatch(/argon2|admin@example.com|hhhh/);
    p.close();
    await app.close();
    await live.close();
  });

  it("hides server error details and limits request floods", async () => {
    const store = createMemoryStore();
    store.listInstruments = async () => {
      throw new Error("connection string postgres://secret@db leaked?");
    };
    const app = buildApp({ provider, store, auth, storeKind: "memory", fetch: offline, requestsPerMinute: 8 });
    const { cookie } = await login(app, PASSWORD);
    const r = await app.inject({ method: "GET", url: "/backtests/abc/bars", headers: { cookie } });
    expect(r.statusCode).toBe(404);
    const crash = await app.inject({ method: "GET", url: "/instruments?market=forex", headers: { cookie } });
    expect(crash.statusCode).toBe(500);
    expect(crash.body).not.toMatch(/secret|postgres/);
    expect(crash.json().error).toMatch(/Something went wrong/);
    let last = 0;
    for (let i = 0; i < 10; i++) last = (await app.inject({ method: "GET", url: "/health" })).statusCode;
    expect(last).toBe(429);
    await app.close();
  });
});
