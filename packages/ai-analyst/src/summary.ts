import { NO_TRADE_MESSAGE } from "@ict/ict-models";
import type { FactSheet } from "./facts";

/**
 * A plain, deterministic answer built only from the fact sheet. Used when
 * no AI key is configured (and in demo mode). Never mentions a price that
 * is not on the sheet, because it only prints sheet text.
 */
export function engineSummary(sheet: FactSheet): string {
  const get = (prefix: string) => sheet.facts.filter((f) => f.id.startsWith(prefix)).map((f) => f.text);
  const lines: string[] = [];
  lines.push(`**${sheet.instrument}** — automatic summary from the ICT engine.`);
  lines.push("", ...get("mtf-bias"), ...get("draw"));
  const ranges = get("range-");
  if (ranges.length) lines.push("", "**Price location**", ...ranges.slice(0, 2).map((t) => `- ${t}`));
  const liq = [...get("bsl-"), ...get("ssl-")];
  if (liq.length) lines.push("", "**Liquidity**", ...liq.slice(0, 4).map((t) => `- ${t}`));
  const confirmed = sheet.setups.filter((s) => s.status === "Confirmed setup" || s.status === "Active trade");
  const forming = sheet.setups.filter((s) => ["Potential setup", "Awaiting confirmation"].includes(s.status));
  lines.push("", "**Models**");
  for (const s of confirmed) lines.push(`- ${sheet.facts.find((f) => f.id === `model-${s.modelId}`)!.text}`);
  for (const s of forming) lines.push(`- ${s.modelName}: ${s.status}. ${s.conditions.filter((c) => c.required && c.result !== "pass").map((c) => c.label).join(", ")} still needed.`);
  if (!confirmed.length && !forming.length) lines.push("- No model has progressed beyond waiting.");
  if (sheet.market === "deriv") lines.push("", ...get("synthetic-caveat"));
  if (!sheet.hasConfirmedSetup) lines.push("", NO_TRADE_MESSAGE);
  else lines.push("", "A confirmed setup means the model's conditions are met. It is not a promise of profit, and the model has not been statistically validated yet.");
  return lines.join("\n");
}
