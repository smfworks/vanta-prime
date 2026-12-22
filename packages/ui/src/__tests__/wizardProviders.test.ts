import { describe, expect, it } from "vitest";
import {
  applySettingsPatch,
  loadDefaultSettings,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { buildProviderUpdate, type StoredProviders } from "../wizardProviders.js";

const stored: StoredProviders = {
  activeId: "chat-main",
  entries: [
    {
      id: "chat-main",
      label: "Main chat",
      kind: "openai-compatible",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "model-a",
      maxTokens: 2048,
      timeoutMs: 30_000,
      roles: ["chat", "vision"],
      declaredHosts: ["127.0.0.1", "cdn.example.com"],
      apiKeyRef: "env:MAIN_KEY",
      secretRef: "env:MAIN_KEY",
    },
    {
      id: "media-one",
      label: "Media",
      kind: "local-http",
      baseUrl: "http://media.example.com/v1",
      model: "image-model",
      roles: ["media"],
      declaredHosts: ["media.example.com"],
      secretRef: "file:media.key",
      apiKeyRef: "file:media.key",
    },
    {
      id: "chat-backup",
      label: "Backup chat",
      kind: "mock",
      baseUrl: "",
      model: "model-b",
      roles: ["chat"],
      declaredHosts: [],
      secretRef: "none",
    },
  ],
  fallbackChains: {
    chat: ["chat-main", "chat-backup"],
    vision: ["chat-main"],
    embeddings: [],
    media: ["media-one"],
  },
};

const editMain = {
  id: "chat-main",
  label: "Main chat",
  kind: "openai-compatible",
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "model-c",
  apiKeyRef: "env:MAIN_KEY",
};

function apply(update: ReturnType<typeof buildProviderUpdate>): VantaSecuritySettings["providers"] {
  const patch = { providers: update } as unknown as Parameters<typeof applySettingsPatch>[1];
  return applySettingsPatch(loadDefaultSettings("/tmp/example"), patch, "/tmp/example").providers;
}

describe("wizard provider updates", () => {
  it("changes only the edited fields and keeps everything else", () => {
    const update = buildProviderUpdate(stored, editMain);
    expect(update.entries[0]).toEqual({ ...stored.entries![0], model: "model-c" });
    expect(update.entries.slice(1)).toEqual(stored.entries!.slice(1));
    expect(update.fallbackChains).toEqual(stored.fallbackChains);
    expect(update.activeId).toBe("chat-main");
  });

  it("survives the gateway's own validation with roles, hosts and chains intact", () => {
    const saved = apply(buildProviderUpdate(stored, editMain));
    expect(saved.entries[0]).toMatchObject({
      model: "model-c",
      maxTokens: 2048,
      roles: ["chat", "vision"],
      declaredHosts: ["127.0.0.1", "cdn.example.com"],
      secretRef: "env:MAIN_KEY",
    });
    expect(saved.entries[1]).toMatchObject({ roles: ["media"], secretRef: "file:media.key" });
    expect(saved.fallbackChains).toEqual(stored.fallbackChains);
  });

  it("puts a newly added provider first for chat and keeps the other chains", () => {
    const saved = apply(
      buildProviderUpdate(stored, {
        id: "chat-new",
        label: "New chat",
        kind: "mock",
        baseUrl: "",
        model: "model-d",
        apiKeyRef: "none",
      })
    );
    expect(saved.activeId).toBe("chat-new");
    expect(saved.entries).toHaveLength(4);
    expect(saved.fallbackChains).toEqual({
      ...stored.fallbackChains,
      chat: ["chat-new", "chat-main", "chat-backup"],
    });
  });

  it("declares the new host when the address moves, and updates both secret fields", () => {
    const saved = apply(
      buildProviderUpdate(stored, {
        ...editMain,
        baseUrl: "https://models.example.com/v1",
        apiKeyRef: "none",
      })
    );
    expect(saved.entries[0]).toMatchObject({
      declaredHosts: ["cdn.example.com", "models.example.com"],
      secretRef: "none",
    });
  });

  it("does not make a media-only provider the active chat model", () => {
    const update = buildProviderUpdate(stored, {
      id: "media-one",
      label: "Media two",
      kind: "local-http",
      baseUrl: "http://media.example.com/v1",
      model: "image-model",
      apiKeyRef: "file:media.key",
    });
    expect(update.activeId).toBe("chat-main");
    expect(update.fallbackChains).toEqual(stored.fallbackChains);
  });
});
