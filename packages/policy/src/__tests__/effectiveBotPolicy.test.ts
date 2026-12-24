import { it, expect } from "vitest";
import { effectiveBotPolicy, loadDefaultSettings } from "../index.js";
it("keeps deny and ask across policy layers", () => {
  const settings = loadDefaultSettings(".");
  const key = "filesystem.readWorkspace";
  const grant = { enabled: true, approval: "allow" } as const;
  expect(effectiveBotPolicy(settings, key, grant)).toBe("deny");
  settings.capabilities[key] = { enabled: true, approval: "ask" };
  expect(effectiveBotPolicy(settings, key, grant)).toBe("ask");
  expect(effectiveBotPolicy(settings, key, grant, "deny")).toBe("deny");
  expect(effectiveBotPolicy(settings, key)).toBe("deny");
});
