/** Regenerates docs/ict-models.md from the model definitions. */
import { writeFileSync } from "node:fs";
import { MODELS, DEFAULT_MODEL_CONFIG, SYNTHETIC_STRATEGIES, syntheticModelConfig } from "./index";

const lines: string[] = [
  "# ICT trading models (Stage 5)",
  "",
  "Generated from `packages/ict-models` (run `pnpm --filter @ict/ict-models docs`). Each model is a checklist over the engine's detections. A model counts as statistically validated on an instrument only when that instrument's own backtest validates it (Stage 9); a confirmed setup means the conditions were met, not that the model is profitable.",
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
lines.push(
  "# Synthetic strategy library (Deriv Stage E)",
  "",
  "Nine strategies for Deriv synthetic indices. Seven may issue a recommendation on an index only after their own backtest on that index validates them; results never transfer between indices. ICT 2022 and Silver Bullet (UTC window) are evaluated only: shown and backtested, never recommended. Spike-driven patterns are never used as evidence, and nothing predicts when a spike or jump will happen.",
  "",
  "| Strategy | Role | Families |",
  "| --- | --- | --- |",
  ...SYNTHETIC_STRATEGIES.map((x) => `| ${x.model.name} | ${x.role === "recommend" ? "May recommend once validated" : "Evaluated only"} | ${x.families === "all" ? "All" : x.families.join(", ")} |`),
  "",
  `Stop buffers: Boom/Crash ${syntheticModelConfig("boom-crash").stopBufferAtr} × ATR, Jump ${syntheticModelConfig("jump").stopBufferAtr} × ATR, Step ${syntheticModelConfig("step").stopBufferAtr} × ATR, others ${syntheticModelConfig("volatility").stopBufferAtr} × ATR (ATR is the median-range measure on Boom/Crash and Jump). Minimum R:R ${syntheticModelConfig("volatility").minRR}.`,
  "",
);
for (const x of SYNTHETIC_STRATEGIES) {
  if (MODELS.some((m) => m.id === x.model.id)) continue; // shared models are described above
  const m = x.model;
  lines.push(`## ${m.name}`, "", m.summary, "", `Synthetic only · entry timeframe ${m.entryTimeframe} · ${x.role === "recommend" ? "may recommend once validated" : "evaluated only"}`, "", "**Conditions (in order)**", "");
  m.conditions.forEach((c, i) => lines.push(`${i + 1}. ${c}`));
  lines.push("", `**Stop:** ${m.stopMethod}`, "", `**Targets:** ${m.targetMethod}`, "", `**Invalidation:** ${m.invalidation}`, "");
}
writeFileSync(new URL("../../../docs/ict-models.md", import.meta.url), lines.join("\n"));
console.log("docs/ict-models.md written");
