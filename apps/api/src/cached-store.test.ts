import { describe, expect, it } from "vitest";
import { createCachedStore } from "./cached-store";
import { createMemoryStore } from "./memory-store";
import { strictSsl, type Store } from "./db";

/** Counts calls that reach the underlying store. */
function counting(inner: Store) {
  const calls: Record<string, number> = {};
  const wrapped = Object.fromEntries(
    Object.entries(inner).map(([k, fn]) => [k, (...a: unknown[]) => ((calls[k] = (calls[k] ?? 0) + 1), (fn as (...x: unknown[]) => unknown)(...a))]),
  ) as unknown as Store;
  return { wrapped, calls };
}

describe("cached store", () => {
  it("serves repeated reads from memory and stays correct after writes", async () => {
    const { wrapped, calls } = counting(createMemoryStore());
    const s = createCachedStore(wrapped);
    await s.saveSetting("a", "alerts", { enabled: true });
    expect(await s.getSetting("a", "alerts")).toEqual({ enabled: true });
    await s.getSetting("a", "alerts");
    expect(calls.getSetting ?? 0).toBe(0); // written through, never re-read

    const t = await s.addTrade({ actor: "a", apiSymbol: "frxEURUSD", symbol: "EUR/USD", market: "forex", direction: "long", lots: 1, entry: 1, stop: 0.99, target: null, riskAmount: 100, modelId: null, notes: "", openedAt: 100 });
    expect(await s.listTrades("a", 0)).toHaveLength(1);
    expect(await s.listTrades("a", 50)).toHaveLength(1);
    expect(calls.listTrades).toBe(1);
    await s.closeTrade("a", t.id, 1.01, 100, 200);
    expect((await s.listTrades("a", 0))[0]!.closedAt).toBe(200);
    expect(await s.listTrades("a", 150)).toHaveLength(0); // closed and opened before 150

    for (let i = 0; i < 5; i++) await s.unreadNotifications("a");
    expect(calls.unreadNotifications).toBe(1);
    await s.addNotification({ actor: "a", dedupeKey: "k", kind: "mss", severity: "info", title: "t", body: "b", symbol: null, data: {}, createdAt: 1 });
    expect(await s.unreadNotifications("a")).toBe(1);
    await s.markNotificationsRead("a", "all", 2);
    expect(await s.unreadNotifications("a")).toBe(0);

    await s.saveValidation({ actor: "a", apiSymbol: "R_75", modelId: "ote", verdict: "insufficient", detail: {}, runId: null, updatedAt: 1 });
    expect(await s.listValidations("a", "R_75")).toHaveLength(1);
    expect(await s.listValidations("a", "frxEURUSD")).toHaveLength(0);
    expect(calls.listValidations).toBe(1);
  });

  it("returns copies, so callers cannot corrupt the cache", async () => {
    const s = createCachedStore(createMemoryStore());
    await s.saveSetting("a", "x", { list: [1] });
    const v = (await s.getSetting("a", "x")) as { list: number[] };
    v.list.push(2);
    expect(await s.getSetting("a", "x")).toEqual({ list: [1] });
  });
});

describe("database URL", () => {
  it("keeps strict certificate checking explicit", () => {
    expect(strictSsl("postgresql://u:p@h/db?sslmode=require&channel_binding=require")).toBe("postgresql://u:p@h/db?sslmode=verify-full&channel_binding=require");
    expect(strictSsl("postgresql://u:p@h/db?x=1&sslmode=prefer")).toBe("postgresql://u:p@h/db?x=1&sslmode=verify-full");
    expect(strictSsl("postgresql://u:p@localhost/db")).toBe("postgresql://u:p@localhost/db");
    expect(strictSsl("postgresql://u:p@h/db?sslmode=disable")).toBe("postgresql://u:p@h/db?sslmode=disable");
  });
});
