import { expect, it } from "vitest";
import { botModelRouting, type AgentContext } from "../index.js";
it("selects only a matching enabled bot and configured provider", () => {
  const context = {
    isolate: true,
    agentId: "alpha",
    profile: {
      id: "alpha",
      enabled: true,
      model: { providerId: "text", modelId: "small" },
    },
  } as AgentContext;
  expect(botModelRouting(context, "alpha", "large", "text")).toBe("small");
  expect(() => botModelRouting(context, "beta", "large", "text")).toThrow();
  expect(() => botModelRouting(context, "alpha", "large", "other")).toThrow();
});
