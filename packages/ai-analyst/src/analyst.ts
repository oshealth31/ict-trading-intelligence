import { NO_TRADE_MESSAGE, type ModelResult } from "@ict/ict-models";
import { factsAsText, type FactSheet } from "./facts";
import { applyGuardrails, findPriceLikeNumbers, resolveRecommendation } from "./guardrails";
import type { Llm, LlmImage } from "./llm";
import { engineSummary } from "./summary";

export const ANALYST_SYSTEM_PROMPT = `You are an ICT (Inner Circle Trader) market analyst inside an analysis-only application. You explain what the application's analysis engine found. You do not place trades.

Rules you must follow:
1. Use ONLY the facts provided between <facts> tags. Cite fact ids in "citedFacts" for every claim.
2. Never state a price, level or number that is not written in the facts. If you are asked for something not in the facts, say it is not available.
3. Never invent a setup. A trade recommendation can only point to a model whose status in the facts is "Confirmed setup" or "Active trade" (set "recommendModelId"). Otherwise set it to null.
4. If no model is confirmed, your answer must end with exactly: "${NO_TRADE_MESSAGE}"
5. A liquidity sweep alone is not a confirmed reversal. Potential setups are not opportunities.
6. Never promise profit or describe anything as guaranteed or risk-free. Call a model validated only if its fact says so; otherwise say it is not validated. On synthetic indices, never recommend a model whose fact says "No recommendation".
7. For Deriv synthetic indices: liquidity means chart levels only; never claim banks or institutions move synthetic prices; Forex sessions do not apply.
8. Be concise and plain. Explain ICT terms briefly when you use them. The user executes trades manually.`;

const ANSWER_TOOL = {
  name: "analyst_answer",
  description: "Your answer to the trader, grounded only in the provided facts.",
  schema: {
    type: "object",
    properties: {
      answer: { type: "string", description: "Answer in plain language (short paragraphs or bullets). Only prices that appear in the facts." },
      citedFacts: { type: "array", items: { type: "string" }, description: "Ids of the facts used." },
      recommendModelId: { type: ["string", "null"], description: "modelId of a CONFIRMED setup from the facts, or null." },
    },
    required: ["answer", "citedFacts", "recommendModelId"],
  },
};

export interface AnalystAnswer {
  answer: string;
  source: "ai" | "engine-summary";
  model: string | null;
  recommendation: ModelResult | null;
  noTrade: boolean;
  citedFacts: Array<{ id: string; text: string }>;
  warnings: string[];
}

export async function ask(sheet: FactSheet, question: string, llm: Llm | null, history: Array<{ role: "user" | "assistant"; text: string }> = []): Promise<AnalystAnswer> {
  if (!llm) {
    return {
      answer: engineSummary(sheet),
      source: "engine-summary",
      model: null,
      recommendation: null,
      noTrade: !sheet.hasConfirmedSetup,
      citedFacts: sheet.facts,
      warnings: ["The AI analyst is not configured (no ANTHROPIC_API_KEY). This is the automatic engine summary."],
    };
  }
  const raw = await llm.structured({
    system: ANALYST_SYSTEM_PROMPT,
    tool: ANSWER_TOOL,
    messages: [...history.slice(-6), { role: "user", text: `<facts>\n${factsAsText(sheet)}\n</facts>\n\nQuestion: ${question}` }],
  });
  const text = typeof raw.answer === "string" ? raw.answer : "";
  const guard = applyGuardrails(text || "No answer was returned.", sheet);
  const rec = resolveRecommendation(typeof raw.recommendModelId === "string" ? raw.recommendModelId : null, sheet.setups);
  const cited = (Array.isArray(raw.citedFacts) ? raw.citedFacts : []).map(String);
  const known = sheet.facts.filter((f) => cited.includes(f.id));
  const warnings = [...guard.warnings];
  if (rec.warning) warnings.push(rec.warning);
  if (cited.length && known.length < cited.length) warnings.push("The AI cited facts that do not exist; they were ignored.");
  return { answer: guard.text, source: "ai", model: llm.name, recommendation: rec.recommendation, noTrade: !rec.recommendation && !sheet.hasConfirmedSetup, citedFacts: known, warnings };
}

// ---------------------------------------------------------------------------

export const SCREENSHOT_PROMPT = `You are reading a trading chart screenshot for an ICT analyst application. Describe what is visible: instrument and timeframe if shown, overall structure (higher highs/lows or lower highs/lows), obvious liquidity (equal highs/lows, recent swing points), visible fair value gaps, and where price sits in the visible range.

Rules: you are estimating from an image. Any price you read is approximate. Never call anything a confirmed signal or recommend a trade. Never promise outcomes. If the image is not a chart or is unreadable, say so.`;

const SCREENSHOT_TOOL = {
  name: "chart_reading",
  description: "Structured reading of a chart screenshot. All prices are visual estimates.",
  schema: {
    type: "object",
    properties: {
      isChart: { type: "boolean" },
      instrument: { type: ["string", "null"] },
      timeframe: { type: ["string", "null"] },
      structure: { type: "string", description: "Bullish, bearish, ranging or unclear, with a short reason." },
      observations: { type: "array", items: { type: "string" }, description: "Liquidity, FVGs, ranges visible. Prices as approximate values." },
      estimatedLevels: { type: "array", items: { type: "object", properties: { label: { type: "string" }, approxPrice: { type: "number" } }, required: ["label", "approxPrice"] } },
      confidence: { type: "string", enum: ["low", "medium", "high"] },
      caveats: { type: "array", items: { type: "string" } },
    },
    required: ["isChart", "structure", "observations", "estimatedLevels", "confidence", "caveats"],
  },
};

export interface ScreenshotReading {
  provenance: "ai-estimate";
  label: "AI VISUAL ESTIMATE";
  isChart: boolean;
  instrument: string | null;
  timeframe: string | null;
  structure: string;
  observations: string[];
  estimatedLevels: Array<{ label: string; approxPrice: number }>;
  confidence: "low" | "medium" | "high";
  caveats: string[];
  /** Always "Not a confirmed signal": screenshots never produce trade setups. */
  signalStatus: "Not a confirmed signal";
  model: string;
}

const STANDARD_CAVEATS = ["Read from an image by AI: prices are approximate and may be wrong.", "Not market data and not a confirmed technical signal. Check against a live chart."];

export async function readScreenshot(image: LlmImage, note: string, llm: Llm): Promise<ScreenshotReading> {
  const raw = await llm.structured({ system: SCREENSHOT_PROMPT, tool: SCREENSHOT_TOOL, maxTokens: 1200, messages: [{ role: "user", text: note ? `Trader's note: ${note}` : "Read this chart.", image }] });
  const strip = (s: string) => s.replace(/\b(confirmed (?:setup|signal)|guaranteed?|risk[- ]free)\b/gi, "[removed]");
  const observations = (Array.isArray(raw.observations) ? raw.observations : []).map((o) => strip(String(o)));
  const levels = (Array.isArray(raw.estimatedLevels) ? raw.estimatedLevels : [])
    .map((l) => l as { label?: unknown; approxPrice?: unknown })
    .filter((l) => typeof l.label === "string" && Number.isFinite(Number(l.approxPrice)))
    .map((l) => ({ label: `≈ ${String(l.label)}`, approxPrice: Number(l.approxPrice) }));
  const caveats = [...STANDARD_CAVEATS, ...(Array.isArray(raw.caveats) ? raw.caveats.map(String) : [])];
  return {
    provenance: "ai-estimate",
    label: "AI VISUAL ESTIMATE",
    isChart: raw.isChart !== false,
    instrument: typeof raw.instrument === "string" ? raw.instrument : null,
    timeframe: typeof raw.timeframe === "string" ? raw.timeframe : null,
    structure: strip(String(raw.structure ?? "unclear")),
    observations,
    estimatedLevels: levels,
    confidence: raw.confidence === "high" || raw.confidence === "medium" ? raw.confidence : "low",
    caveats,
    signalStatus: "Not a confirmed signal",
    model: llm.name,
  };
}

export { findPriceLikeNumbers };
