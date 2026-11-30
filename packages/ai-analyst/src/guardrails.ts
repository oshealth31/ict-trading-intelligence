import { NO_TRADE_MESSAGE, type ModelResult } from "@ict/ict-models";
import type { FactSheet } from "./facts";

export interface GuardrailReport {
  text: string;
  warnings: string[];
  redactedNumbers: string[];
}

/**
 * Finds numbers in text that look like prices: they have ≥ 3 decimals,
 * a thousands separator, or a decimal and a value ≥ 10. Times (10:00),
 * percentages (67%) and R multiples (2R, 2×) are ignored.
 */
export function findPriceLikeNumbers(text: string): Array<{ raw: string; value: number; index: number }> {
  const out: Array<{ raw: string; value: number; index: number }> = [];
  const re = /(?<![\d.:])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+)(?![\d:])(?!\s*(?:%|R\b|×|x\b|pips?\b))/g;
  for (const m of text.matchAll(re)) {
    const raw = m[1]!;
    const value = Number(raw.replace(/,/g, ""));
    const decimals = raw.includes(".") ? raw.split(".")[1]!.length : 0;
    const priceLike = decimals >= 3 || raw.includes(",") || (decimals > 0 && value >= 10);
    if (priceLike && Number.isFinite(value)) out.push({ raw, value, index: m.index! });
  }
  return out;
}

function isAllowed(value: number, sheet: FactSheet): boolean {
  const tol = Math.max(1.5 * 10 ** -sheet.decimals, Math.abs(value) * 1e-7);
  return sheet.allowedPrices.some((p) => Math.abs(p - value) <= tol) || sheet.allowedNumbers.some((n) => Math.abs(n - value) < 1e-9);
}

const GUARANTEE_SRC = /\b(guaranteed?|risk[- ]free|sure (?:win|thing)|can(?:'|no)t lose|100% (?:certain|sure|win)|definitely (?:will|going to) (?:rise|fall|go))\b/gi;
const MANIPULATION_SRC = /\b(banks?|institutions?|market makers?|smart money)\b[^.]{0,40}\b(manipulat\w*|hunt\w*|engineer\w*)/gi;

/**
 * Deterministic checks on any AI text before it reaches the user:
 * 1. every price must be on the fact sheet (otherwise replaced by "[unverified price removed]");
 * 2. guarantee language is removed;
 * 3. on synthetics, claims of institutional manipulation are removed;
 * 4. if the engine has no confirmed setup, the NO TRADE line must be present.
 */
export function applyGuardrails(text: string, sheet: FactSheet): GuardrailReport {
  const warnings: string[] = [];
  const redacted: string[] = [];
  let out = text;

  const bad = findPriceLikeNumbers(out).filter((n) => !isAllowed(n.value, sheet));
  for (const n of [...bad].reverse()) {
    out = out.slice(0, n.index) + "[unverified price removed]" + out.slice(n.index + n.raw.length);
    redacted.push(n.raw);
  }
  if (redacted.length) warnings.push(`Removed ${redacted.length} price(s) that were not in the engine's data: ${redacted.join(", ")}.`);

  // Fresh regexes per call: global regexes keep state between uses.
  const GUARANTEE = new RegExp(GUARANTEE_SRC.source, "gi");
  const MANIPULATION = new RegExp(MANIPULATION_SRC.source, "gi");
  if (new RegExp(GUARANTEE_SRC.source, "i").test(out)) {
    out = out.replace(GUARANTEE, "[no guarantee is possible]");
    warnings.push("Removed language that implied a guaranteed outcome.");
  }

  if (sheet.market === "deriv" && new RegExp(MANIPULATION_SRC.source, "i").test(out)) {
    out = out.replace(MANIPULATION, "[removed: synthetic prices are not driven by institutions]");
    warnings.push("Removed a claim of institutional manipulation on a synthetic index.");
  }

  if (!sheet.hasConfirmedSetup && !out.includes(NO_TRADE_MESSAGE)) {
    out = `${out.trim()}\n\n${NO_TRADE_MESSAGE}`;
    if (/\b(buy|sell|go long|go short|enter)\b/i.test(text)) warnings.push("The engine has no confirmed setup, so any entry suggestion is not a recommendation.");
  }

  return { text: out, warnings, redactedNumbers: redacted };
}

/**
 * The AI may only point at an engine result; it never supplies the plan.
 * Returns the engine's own result when it is confirmed, else null.
 */
export function resolveRecommendation(modelId: string | null | undefined, setups: ModelResult[]): { recommendation: ModelResult | null; warning: string | null } {
  const confirmed = setups.filter((s) => s.status === "Confirmed setup" || s.status === "Active trade");
  if (!modelId) return { recommendation: null, warning: null };
  const pick = setups.find((s) => s.modelId === modelId);
  if (!pick) return { recommendation: null, warning: `The AI referred to an unknown model (${modelId}); ignored.` };
  if (!confirmed.includes(pick)) return { recommendation: null, warning: `The AI pointed to ${pick.modelName}, but the engine status is "${pick.status}", so it is not a recommendation.` };
  // Synthetics: the API's gate decides (validated strategy, not evaluate-only).
  const gate = (pick as { recommendation?: { allowed: boolean; reason: string } }).recommendation;
  if (gate && !gate.allowed) return { recommendation: null, warning: `The AI pointed to ${pick.modelName}, but on this index it cannot be recommended: ${gate.reason}` };
  return { recommendation: pick, warning: null };
}
