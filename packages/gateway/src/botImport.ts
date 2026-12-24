import { uploadAvatar } from "./botAssets.js";
import { randomUUID } from "node:crypto";
import {
  BotError,
  parseBundle,
  serializeBundle,
  exportBundle,
  normalizeAgentCapabilities,
  evaluateAgentCapability,
  type AgentProfileStore,
} from "@vanta-prime/agents";
import { CAPABILITY_KEYS, type PolicyEngine } from "@vanta-prime/policy";
import { schedulePreview } from "@vanta-prime/scheduler";
import { requiredString } from "./botScope.js";

function validatedManifest(text: unknown) {
  try {
    return parseBundle(requiredString(text));
  } catch {
    throw new BotError(
      "BOT_INVALID",
      "Invalid bundle. Check the version, fields, paths, references and size."
    );
  }
}
export function importBot(
  store: AgentProfileStore,
  policy: PolicyEngine,
  skills: string[],
  workflows: string[],
  method: string,
  p: Record<string, unknown>
) {
  if (p.agentId !== undefined)
    throw new BotError("BOT_SCOPE_MISMATCH", "Use a fresh bot identity.");
  const clone = method === "studio.clone";
  const b = clone ? exportBundle(store, requiredString(p.botId)) : validatedManifest(p.bundle);
  const settings = policy.getSettings();
  const { primary, ...modelSettings } = b.model;
  const unresolved = [
    ...b.skills
      .filter((s) => s.source === "local" || !skills.includes(s.skillId))
      .map((s) => s.skillId),
    ...b.workflows.filter((w) => !workflows.includes(w.workflowId)).map((w) => w.workflowId),
    ...[primary, ...modelSettings.fallbacks].flatMap((t) =>
      t &&
      !settings.providers.entries.some((e) => e.id === t.providerId && e.roles.includes("chat"))
        ? [t.providerId]
        : []
    ),
  ];
  const jobs = b.automations.map((j) => {
    const a = j.action;
    if (
      a.kind === "workflow" &&
      !b.workflows.some((w) => w.workflowId === a.workflowId && w.enabled)
    )
      unresolved.push(a.workflowId);
    return { ...j, nextRunAt: schedulePreview(j.trigger).dates[0] };
  });
  const { name, description, ...identity } = b.metadata;
  const { systemPrompt, ...persona } = b.persona;
  const conflict = store.bots.slugTaken(identity.slug);
  const capabilities = normalizeAgentCapabilities(b.policy.capabilities);
  const permissions = CAPABILITY_KEYS.filter((k) => capabilities[k].enabled).map((k) => ({
    key: k,
    requested: capabilities[k].approval,
    effective: evaluateAgentCapability(
      settings,
      { ...store.require("primary"), id: "preview", enabled: true, capabilities },
      k,
      {}
    ).mode,
  }));
  if (method === "studio.preview")
    return {
      valid: true,
      unresolved,
      permissions,
      conflict: conflict ? "A unique suffix will be added" : null,
      manifest: b,
      paused: true,
    };
  return store.bots.provisionOnce(
    requiredString(p.operationId),
    JSON.stringify([method, p.paused, serializeBundle(b)]),
    () => {
      if (unresolved.length)
        throw new BotError("BOT_INVALID", "Resolve catalog references before applying.");
      const id = randomUUID();
      if (conflict) identity.slug = identity.slug.slice(0, 54) + "-" + id.slice(0, 8);
      store.bots.create({
        operationId: randomUUID(),
        paused: method !== "studio.provision" || p.paused !== false,
        profile: {
          id,
          name,
          description,
          identity,
          persona,
          systemPrompt,
          model: primary,
          modelSettings,
          capabilities,
        },
      });
      for (const s of b.skills) store.bindings.bind(id, "skill", s.skillId, s);
      for (const w of b.workflows) store.bindings.bind(id, "workflow", w.workflowId, w);
      for (const j of jobs) {
        const jobId = randomUUID();
        store.bindings.save(id, "job", jobId, { ...j, id: jobId, revision: 1, enabled: false });
      }
      if (b.avatarPixels) uploadAvatar(store, id, b.avatarPixels, store.bots.metadata(id).revision);
      store.bindings.namespace(id);
      return store.bots.get(id);
    }
  );
}
