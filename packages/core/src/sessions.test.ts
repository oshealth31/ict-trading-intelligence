import { describe, expect, it } from "vitest";
import { DEFAULT_FOREX_WINDOWS, formatInZone, resolveWindow, zonedTimeToUtc } from "./sessions";

describe("time-zone conversion", () => {
  it("handles New York daylight saving (EDT in July, EST in January)", () => {
    expect(zonedTimeToUtc(2026, 7, 15, "08:00", "America/New_York").toISOString()).toBe("2026-07-15T12:00:00.000Z");
    expect(zonedTimeToUtc(2026, 1, 15, "08:00", "America/New_York").toISOString()).toBe("2026-01-15T13:00:00.000Z");
  });

  it("handles London daylight saving", () => {
    expect(zonedTimeToUtc(2026, 7, 1, "08:00", "Europe/London").toISOString()).toBe("2026-07-01T07:00:00.000Z");
    expect(zonedTimeToUtc(2026, 12, 1, "08:00", "Europe/London").toISOString()).toBe("2026-12-01T08:00:00.000Z");
  });

  it("shows the NY AM kill zone in Gaborone time across the year", () => {
    const kz = DEFAULT_FOREX_WINDOWS.find((w) => w.id === "kz-ny")!;
    const summer = resolveWindow(kz, 2026, 7, 15);
    const winter = resolveWindow(kz, 2026, 12, 15);
    expect(formatInZone(summer.startUtc, "Africa/Gaborone")).toBe("13:00");
    expect(formatInZone(winter.startUtc, "Africa/Gaborone")).toBe("14:00");
  });

  it("rolls windows that cross midnight into the next day", () => {
    const asia = DEFAULT_FOREX_WINDOWS.find((w) => w.id === "kz-asia")!;
    const r = resolveWindow(asia, 2026, 12, 15);
    expect(r.endUtc.getTime() - r.startUtc.getTime()).toBe(4 * 3600 * 1000);
  });
});
