import { templates, slug } from "./botTemplates.js";
export type Model = { providerId: string; modelId: string };
export type Draft = {
  name: string;
  description: string;
  systemPrompt: string;
  identity: {
    slug: string;
    role: string;
    tagline: string;
    tags: string[];
    accentColor: string;
    avatar: { kind: string; glyph?: string; assetId?: string };
  };
  persona: { guardrails: string[]; starterPrompts: string[]; responseStyle?: string };
  model: Model | null;
  modelSettings: { fallbacks: Model[]; contextLimit?: number };
  capabilities: Record<string, { enabled: boolean; approval: string }>;
};
export type Profile = {
  agent: Draft & { id: string };
  metadata: Pick<Draft, "identity" | "persona" | "modelSettings"> & {
    revision: number;
    status: string;
  };
};
export type Editor = { draft: Draft; change: (patch: Partial<Draft>) => void };
export function start(index = 0): Draft {
  const [title, systemPrompt] = templates[index];
  const name = index ? title : "";
  return {
    name,
    systemPrompt,
    description: systemPrompt,
    identity: {
      slug: slug(name),
      role: name,
      tagline: "",
      tags: [],
      accentColor: "#2563eb",
      avatar: { kind: "glyph", glyph: name[0] || "◇" },
    },
    persona: { guardrails: [], starterPrompts: [] },
    model: null,
    modelSettings: { fallbacks: [] },
    capabilities: {},
  };
}
export function editable({ agent, metadata }: Profile): Draft {
  const { name, description, systemPrompt, model, capabilities } = agent;
  const { identity, persona, modelSettings } = metadata;
  return {
    name,
    description,
    systemPrompt,
    model: model ?? null,
    capabilities,
    identity,
    persona,
    modelSettings,
  };
}
export function diff(base: Draft, draft: Draft) {
  return Object.fromEntries(
    Object.entries(draft).filter(
      ([k, v]) => JSON.stringify(v) !== JSON.stringify(base[k as keyof Draft])
    )
  );
}
