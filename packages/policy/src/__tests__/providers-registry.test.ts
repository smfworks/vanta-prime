import { describe, expect, it } from "vitest";
import {
  listProviderRoles,
  listProviders,
  parseSettings,
} from "../index.js";

describe("provider registry settings", () => {
  it("loads Phase 2 provider entries without roles or declaredHosts", () => {
    const settings = parseSettings(
      {
        providers: {
          activeId: "local-default",
          entries: [
            {
              id: "local-default",
              label: "Local OpenAI-compatible",
              kind: "openai-compatible",
              baseUrl: "http://127.0.0.1:11434/v1",
              model: "llama3.3",
              apiKeyRef: "none",
            },
          ],
        },
      },
      "/tmp/vp-workspace"
    );
    expect(settings.providers.entries[0]?.roles).toEqual(["chat"]);
    expect(settings.providers.entries[0]?.declaredHosts).toEqual(["127.0.0.1"]);
    expect(settings.providers.entries[0]?.secretRef).toBe("none");
    expect(settings.providers.fallbackChains.chat).toEqual(["local-default"]);
    const listed = listProviders(settings);
    expect(listed.entries[0]?.secretStatus).toBe("none");
    expect(listProviderRoles(settings).roles.chat.chain).toEqual(["local-default"]);
  });

  it("rejects a baseUrl host that is missing from declaredHosts", () => {
    expect(() =>
      parseSettings(
        {
          providers: {
            activeId: "hosted",
            entries: [
              {
                id: "hosted",
                label: "Hosted",
                kind: "openai-compatible",
                baseUrl: "http://127.0.0.1:8080/v1",
                model: "local-model",
                declaredHosts: ["models.example"],
                secretRef: "none",
              },
            ],
          },
        },
        "/tmp/vp-workspace"
      )
    ).toThrow(/UNDECLARED_OUTBOUND_HOST/);
  });
});
