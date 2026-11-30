import { describe, expect, it } from "vitest";
import { NO_TRADE_MESSAGE, type ModelResult } from "@ict/ict-models";
import { ask, readScreenshot, ANALYST_SYSTEM_PROMPT } from "./analyst";
import { buildFacts, type FactSheet } from "./facts";
import { applyGuardrails, findPriceLikeNumbers, resolveRecommendation } from "./guardrails";
import { AnthropicLlm, FakeLlm } from "./llm";
import { engineSummary } from "./summary";

function setup(status: ModelResult["status"], modelId: ModelResult["modelId"] = "sweep-mss"): ModelResult {
  const confirmed = status === "Confirmed setup";
  return {
    modelId,
    modelName: modelId === "sweep-mss" ? "Liquidity Sweep + MSS" : "ICT Unicorn Model",
    market: "forex",
    status,
    direction: "bullish",
    conditions: [{ id: "mss", label: "Displacement + MSS", role: "structure", required: true, result: confirmed ? "pass" : "pending", detail: "x", evidence: [] }],
    plan: confirmed ? { direction: "bullish", entry: { low: 1.0841, high: 1.0845, refined: 1.0843, source: "FVG CE" }, stop: 1.0832, stopReason: "", targets: [{ price: 1.0871, label: "pdh (1H)", source: "liquidity" }], rr: 2.55 } : null,
    lifecycle: { state: "pending" },
    reasonsFor: [],
    reasonsAgainst: [],
    invalidation: "",
    entryTimeframe: "5M",
    confirmationTimeframe: "5M",
    confirmedAt: confirmed ? 1 : null,
    asOf: 1,
    setupKey: "k",
    statisticallyValidated: false,
    notes: [],
  };
}

function sheet(setups: ModelResult[], market: "forex" | "deriv" = "forex"): FactSheet {
  return buildFacts({ symbol: "frxEURUSD", instrument: "EUR/USD", market, decimals: 5, mtf: null, analyses: [], lastClose: 1.0858, setups });
}

describe("price detection", () => {
  it("finds price-like numbers and ignores times, percentages and R multiples", () => {
    const found = findPriceLikeNumbers("Price 1.08430 broke 41,250.37 at 10:30 with 67% agreement, 2R target, 2.5 R:R, pip size 0.0001x").map((n) => n.raw);
    expect(found).toContain("1.08430");
    expect(found).toContain("41,250.37");
    expect(found).not.toContain("67");
    expect(found.some((r) => r.startsWith("10"))).toBe(false);
  });
});

describe("guardrails", () => {
  const s = sheet([setup("Confirmed setup")]);

  it("keeps prices from the fact sheet, in any formatting", () => {
    const r = applyGuardrails("Entry near 1.08430 (refined 1.0843), stop 1.08320.", s);
    expect(r.redactedNumbers).toEqual([]);
    expect(r.text).toContain("1.0843");
  });

  it("removes prices the engine never produced", () => {
    const r = applyGuardrails("Target 1.09500 is likely, stop at 1.08320.", s);
    expect(r.redactedNumbers).toEqual(["1.09500"]);
    expect(r.text).toContain("[unverified price removed]");
    expect(r.text).toContain("1.08320");
    expect(r.warnings[0]).toMatch(/not in the engine's data/);
  });

  it("removes guarantee language", () => {
    const r = applyGuardrails("This is a guaranteed winner and risk-free.", s);
    expect(r.text).not.toMatch(/guaranteed|risk-free/i);
    expect(r.warnings.join(" ")).toMatch(/guaranteed outcome/);
  });

  it("works repeatedly (no regex state carried between calls)", () => {
    for (let i = 0; i < 3; i++) expect(applyGuardrails("A guaranteed move.", s).text).not.toMatch(/guaranteed/);
  });

  it("removes claims of institutional manipulation on synthetics", () => {
    const d = sheet([], "deriv");
    const r = applyGuardrails("Banks are manipulating this index to hunt stops.", d);
    expect(r.text).toMatch(/not driven by institutions/);
  });

  it("appends the NO TRADE line whenever the engine has no confirmed setup", () => {
    const none = sheet([setup("Potential setup")]);
    const r = applyGuardrails("You could buy here.", none);
    expect(r.text.endsWith(NO_TRADE_MESSAGE)).toBe(true);
    expect(r.warnings.join(" ")).toMatch(/not a recommendation/);
  });
});

describe("recommendations come from the engine, not the AI", () => {
  it("accepts a pointer to a confirmed engine setup and returns the engine's plan", () => {
    const setups = [setup("Confirmed setup")];
    const r = resolveRecommendation("sweep-mss", setups);
    expect(r.recommendation?.plan?.stop).toBe(1.0832);
  });

  it("rejects a pointer to a setup the engine has not confirmed", () => {
    const r = resolveRecommendation("unicorn", [setup("Confirmed setup"), setup("Potential setup", "unicorn")]);
    expect(r.recommendation).toBeNull();
    expect(r.warning).toMatch(/not a recommendation/);
  });

  it("rejects a confirmed synthetic setup whose strategy is not validated on the index", () => {
    const gated = { ...setup("Confirmed setup"), recommendation: { allowed: false, reason: "No backtest on this index yet." } };
    const r = resolveRecommendation("sweep-mss", [gated]);
    expect(r.recommendation).toBeNull();
    expect(r.warning).toMatch(/cannot be recommended/);
    const ok = { ...setup("Confirmed setup"), recommendation: { allowed: true, reason: "Validated." } };
    expect(resolveRecommendation("sweep-mss", [ok]).recommendation).not.toBeNull();
  });
});

describe("ask()", () => {
  it("returns NO TRADE and drops an invented setup and prices", async () => {
    const llm = new FakeLlm(() => ({ answer: "Strong buy at 1.07999 targeting 1.10000. Guaranteed.", citedFacts: ["instrument", "made-up"], recommendModelId: "sweep-mss" }));
    const r = await ask(sheet([setup("Awaiting confirmation")]), "Should I buy?", llm);
    expect(r.noTrade).toBe(true);
    expect(r.recommendation).toBeNull();
    expect(r.answer).not.toContain("1.07999");
    expect(r.answer).not.toContain("1.10000");
    expect(r.answer).not.toMatch(/guaranteed/i);
    expect(r.answer.endsWith(NO_TRADE_MESSAGE)).toBe(true);
    expect(r.warnings.length).toBeGreaterThanOrEqual(3);
    expect(r.citedFacts.map((f) => f.id)).toEqual(["instrument"]);
  });

  it("passes the facts and rules to the model", async () => {
    const llm = new FakeLlm(() => ({ answer: "ok", citedFacts: [], recommendModelId: null }));
    await ask(sheet([setup("Confirmed setup")]), "Bias?", llm);
    expect(llm.requests[0]!.system).toBe(ANALYST_SYSTEM_PROMPT);
    expect(llm.requests[0]!.messages.at(-1)!.text).toMatch(/<facts>[\s\S]*model-sweep-mss[\s\S]*<\/facts>/);
  });

  it("returns a confirmed recommendation when the engine confirms it", async () => {
    const llm = new FakeLlm(() => ({ answer: "The sweep-and-MSS setup is confirmed: entry 1.08410–1.08450, stop 1.08320. Not yet validated statistically.", citedFacts: ["model-sweep-mss"], recommendModelId: "sweep-mss" }));
    const r = await ask(sheet([setup("Confirmed setup")]), "Any setups?", llm);
    expect(r.noTrade).toBe(false);
    expect(r.recommendation?.modelId).toBe("sweep-mss");
    expect(r.warnings).toEqual([]);
  });

  it("falls back to the engine summary when no AI is configured", async () => {
    const r = await ask(sheet([setup("Potential setup")]), "Anything?", null);
    expect(r.source).toBe("engine-summary");
    expect(r.answer).toContain(NO_TRADE_MESSAGE);
    expect(r.warnings[0]).toMatch(/not configured/);
  });
});

describe("engine summary", () => {
  it("never contains a price that is not on the fact sheet", () => {
    const s = sheet([setup("Confirmed setup"), setup("Potential setup", "unicorn")]);
    expect(applyGuardrails(engineSummary(s), s).redactedNumbers).toEqual([]);
  });
});

describe("screenshot reading", () => {
  it("is always labelled an AI visual estimate and never a signal", async () => {
    const llm = new FakeLlm(() => ({ isChart: true, instrument: "EUR/USD", timeframe: "15M", structure: "Bullish: confirmed setup forming", observations: ["Equal highs near 1.0890", "Guaranteed breakout"], estimatedLevels: [{ label: "Equal highs", approxPrice: 1.089 }], confidence: "medium", caveats: [] }));
    const r = await readScreenshot({ mediaType: "image/png", base64: "AAAA" }, "", llm);
    expect(r.provenance).toBe("ai-estimate");
    expect(r.label).toBe("AI VISUAL ESTIMATE");
    expect(r.signalStatus).toBe("Not a confirmed signal");
    expect(r.structure).not.toMatch(/confirmed setup/i);
    expect(r.observations.join(" ")).not.toMatch(/guaranteed/i);
    expect(r.estimatedLevels[0]!.label.startsWith("≈")).toBe(true);
    expect(r.caveats[0]).toMatch(/approximate/);
    expect(llm.requests[0]!.messages[0]!.image?.mediaType).toBe("image/png");
  });
});

describe("Anthropic client", () => {
  it("sends a forced-tool Messages request and reads the tool input", async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      captured = { url, init };
      return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "t", input: { answer: "hi" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const llm = new AnthropicLlm({ apiKey: "sk-test", model: "claude-sonnet-5-5", fetchImpl });
    const out = await llm.structured({ system: "s", tool: { name: "t", description: "d", schema: { type: "object" } }, messages: [{ role: "user", text: "q" }] });
    expect(out).toEqual({ answer: "hi" });
    expect(captured!.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = captured!.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-test");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(String(captured!.init.body));
    expect(body.tool_choice).toEqual({ type: "tool", name: "t" });
    expect(body.model).toBe("claude-sonnet-5-5");
  });

  it("surfaces API errors", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: "invalid x-api-key" } }), { status: 401 })) as unknown as typeof fetch;
    const llm = new AnthropicLlm({ apiKey: "bad", model: "m", fetchImpl });
    await expect(llm.structured({ system: "s", tool: { name: "t", description: "d", schema: {} }, messages: [{ role: "user", text: "q" }] })).rejects.toMatchObject({ status: 401 });
  });
});
