import type { Direction } from "@ict/ict-engine";
import { confirmedTime, deriveStatus, known, lifecycle, summarise } from "./helpers";
import type { Condition, ModelDefinition, ModelInput, ModelResult, TradePlan } from "./types";

/** Assembles a model result: status, confirmation time and lifecycle. */
export function finish(
  def: Pick<ModelDefinition, "id" | "name" | "entryTimeframe" | "confirmationTimeframe">,
  input: ModelInput,
  conditions: Condition[],
  direction: Direction | null,
  plan: TradePlan | null,
  setupKey: string,
  invalidation: string,
  notes: string[] = [],
): ModelResult {
  let status = deriveStatus(conditions, { state: "pending" });
  const confirmedAt = confirmedTime(conditions, known(input.entry), status);
  const life = status === "Confirmed setup" ? lifecycle(plan, confirmedAt, input.entryBars) : ({ state: "pending" } as const);
  status = deriveStatus(conditions, life);
  const showPlan = status !== "No trade" && status !== "Waiting for setup" && status !== "Potential setup";
  if (input.market === "deriv") notes.push("Not validated on synthetic indices. Synthetic-specific strategies come in Deriv Stage E.");
  return {
    modelId: def.id,
    modelName: def.name,
    market: input.market,
    status,
    direction: status === "No trade" ? null : direction,
    conditions,
    plan: showPlan ? plan : null,
    lifecycle: life,
    ...summarise(conditions),
    invalidation,
    entryTimeframe: def.entryTimeframe,
    confirmationTimeframe: def.confirmationTimeframe,
    confirmedAt,
    asOf: input.entry.asOf,
    setupKey,
    statisticallyValidated: false,
    notes,
  };
}
