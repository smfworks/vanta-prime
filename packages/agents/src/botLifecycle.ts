import type { AgentProfileStore } from "./store.js";
import { protectSystem } from "./botRegistry.js";
import { BotError } from "./botSchema.js";
export function impact(store: AgentProfileStore, id: string) {
  const { revision, status } = store.bots.metadata(id);
  return {
    botId: id,
    revision,
    status,
    skills: store.bindings.skills(id).map((s) => s.skillId),
    workflows: store.bindings.list<{ workflowId: string }>(id, "workflow").map((w) => w.workflowId),
    jobs: store.bindings.list<{ name: string }>(id, "job").map((j) => j.name),
    routes: store
      .listRules()
      .filter((r) => r.targetAgentId === id)
      .map((r) => r.id),
    retention: "Keep workspace and isolated memory. Remove bindings and jobs.",
  };
}
export function retire(
  store: AgentProfileStore,
  id: string,
  confirmation: unknown,
  revision: unknown
) {
  protectSystem(id);
  return store.bots.atomic(() => {
    const prior = store.bots.retirement(id);
    if (prior && confirmation === id && prior.revision === revision) return prior;
    const report = impact(store, id);
    if (
      confirmation !== id ||
      report.status !== "archived" ||
      report.revision !== revision ||
      report.routes.length
    )
      throw new BotError(
        "BOT_DELETE_CONFLICT",
        "Archive first, remove routing rules and confirm the current bot ID."
      );
    store.bots.recordRetirement(id, { ...report, deleted: true });
    store.delete(id);
    return { ...report, deleted: true };
  });
}
