import { BotError, impact, retire, type AgentProfileStore } from "@vanta-prime/agents";
import type { BotRuns } from "./botRuns.js";
export function retirement(
  store: AgentProfileStore,
  runs: BotRuns,
  id: string,
  p: Record<string, unknown>,
  apply: boolean
) {
  // Never retain a preview or trust its run count when committing.
  if (!apply) return { ...impact(store, id), active: runs.active(id) };
  if (p.confirmation !== id || !Number.isSafeInteger(p.expectedRevision))
    throw new BotError("BOT_DELETE_CONFLICT", "Confirm the bot ID and current revision.");
  if (runs.active(id).length) throw new BotError("BOT_RUN_CONFLICT", "Wait for active runs to drain.");
  return retire(store, id, p.confirmation, p.expectedRevision);
}
