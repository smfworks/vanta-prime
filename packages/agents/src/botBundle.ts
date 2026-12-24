import { stringify } from "yaml";
import { portableInputs, parseBundle, type BotBundle } from "./botBundleValidation.js";
import type { AgentProfileStore } from "./store.js";
import type { BotWorkflowBinding } from "./botBindings.js";

export function serializeBundle(bundle: BotBundle, yaml = false) {
  const data = parseBundle(JSON.stringify(bundle));
  return yaml
    ? stringify(data, { aliasDuplicateObjects: false })
    : JSON.stringify(data, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]])
            )
          : v
      );
}
export function exportBundle(store: AgentProfileStore, id: string) {
  const { agent: a, metadata: m } = store.bots.get(id);
  const { providerId, modelId } = a.model ?? {};
  const avatar =
    m.identity.avatar.kind === "image" ? { kind: "glyph", glyph: "●" } : m.identity.avatar;
  return parseBundle(
    JSON.stringify({
      apiVersion: "vanta.bots/v1",
      kind: "BotBundle",
      avatarPixels:
        m.identity.avatar.kind === "image"
          ? store.bindings.list<{ pixels: string }>(id, "avatar")[0]?.pixels
          : undefined,
      metadata: { ...m.identity, avatar, name: a.name, description: a.description },
      persona: { ...m.persona, systemPrompt: a.systemPrompt },
      model: {
        ...m.modelSettings,
        primary: providerId && modelId ? { providerId, modelId } : null,
      },
      policy: { capabilities: a.capabilities },
      skills: store.bindings.skills(id).map(({ skillId, source, enabled, configuration }) => ({
        skillId,
        source,
        enabled,
        configuration,
      })),
      workflows: store.bindings
        .list<BotWorkflowBinding>(id, "workflow")
        .map(({ workflowId, enabled, defaultInputs }) => ({
          workflowId,
          enabled,
          defaultInputs: portableInputs(defaultInputs),
        })),
      automations: store.bindings
        .list<BotBundle["automations"][number]>(id, "job")
        .map(({ name, trigger, action }) => ({
          name,
          trigger,
          action:
            action.kind === "workflow"
              ? { ...action, inputs: portableInputs(action.inputs) }
              : action,
        })),
    })
  );
}
