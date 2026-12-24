import { BotError, impact, retire, type AgentProfileStore } from "@vanta-prime/agents";
import type { BotRuns } from "./botRuns.js";
export function retirement(
  store: AgentProfileStore,
  runs: BotRuns,
  id: string,
  p: Record<string, unknown>,
  apply: boolean
) {
  const active = runs.active(id);
  if (!apply) return { ...impact(store, id), active };
  if (active.length) throw new BotError("BOT_RUN_CONFLICT", "Wait for active runs to drain.");
  return retire(store, id, p.confirmation, p.expectedRevision);
}
