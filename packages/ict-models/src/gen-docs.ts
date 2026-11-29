/** Regenerates docs/ict-models.md from the model definitions. */
import { writeFileSync } from "node:fs";
import { MODELS, DEFAULT_MODEL_CONFIG } from "./index";

const lines: string[] = [
  "# ICT trading models (Stage 5)",
  "",
  "Generated from `packages/ict-models` (run `pnpm --filter @ict/ict-models docs`). Each model is a checklist over the engine's detections. **None has been statistically validated yet** (backtesting arrives in Stage 9), so a confirmed setup means the conditions were met, not that the model is profitable.",
  "",
  "## How status is decided",
  "",
  "| Status | When |",
  "| --- | --- |",
  "| No trade | Any required condition fails (e.g. no bias, R:R below minimum, window closed) |",
  "| Waiting for setup | Gates pass, nothing has triggered |",
  "| Potential setup | The trigger happened (usually a liquidity sweep). A sweep alone is never a reversal |",
  "| Awaiting confirmation | Structure confirmed (displacement MSS) but the entry or plan is incomplete |",
  "| Confirmed setup | Every required condition passes, including R:R |",
  "| Active trade | After confirmation, price returned to the entry zone (analysis only: you execute manually) |",
  "| Target reached / Stop loss reached | After entry, TP1 or the stop was hit (stop assumed first if both in one bar) |",
  "| Setup invalidated | Stop level breached, or target reached, before any return to the entry zone |",
  "",
  "On Deriv, statuses collapse to Monitoring / Confirmed setup / No trade.",
  "",
  "## Defaults",
  "",
  `Minimum R:R ${DEFAULT_MODEL_CONFIG.minRR} · lookback ${DEFAULT_MODEL_CONFIG.lookbackBars} entry-timeframe bars · displacement required for MSS: ${DEFAULT_MODEL_CONFIG.requireDisplacement ? "yes" : "no"} · stop buffer ${DEFAULT_MODEL_CONFIG.stopBufferAtr} × ATR(14). All configurable per model.`,
  "",
];
for (const m of MODELS) {
  lines.push(`## ${m.name}`, "", m.summary, "", `Markets: ${m.markets.join(", ")} · entry timeframe ${m.entryTimeframe} · confirmation ${m.confirmationTimeframe}`, "", "**Conditions (in order)**", "");
  m.conditions.forEach((c, i) => lines.push(`${i + 1}. ${c}`));
  lines.push("", `**Stop:** ${m.stopMethod}`, "", `**Targets:** ${m.targetMethod}`, "", `**Invalidation:** ${m.invalidation}`, "");
}
writeFileSync(new URL("../../../docs/ict-models.md", import.meta.url), lines.join("\n"));
console.log("docs/ict-models.md written");
