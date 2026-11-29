import { describe, expect, it } from "vitest";
import { buildApp } from "./app";

describe("API skeleton", () => {
  const app = buildApp();

  it("reports analysis-only mode and an unconfigured provider", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe("analysis-only");
    expect(body.providers.deriv.state).toBe("not_configured");
  });

  it("returns market features and rejects unknown markets", async () => {
    const ok = await app.inject({ method: "GET", url: "/markets/deriv/features" });
    expect(ok.json().economicCalendar).toBe(false);
    const bad = await app.inject({ method: "GET", url: "/markets/crypto/features" });
    expect(bad.statusCode).toBe(400);
  });

  it("never invents a price when no provider is connected", async () => {
    const res = await app.inject({ method: "GET", url: "/prices/EURUSD" });
    expect(res.statusCode).toBe(503);
    expect(res.json().provenance).toBe("unavailable");
  });
});
