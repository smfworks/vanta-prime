import { expect, it } from "vitest";
import { createGateway } from "../server.js";
import { rpcAccessError } from "../api.js";

it.each(["settings.setCapability", "settings.update", "audit.migrateAnchor"])("restricts %s to operators", (method) => {
  expect(rpcAccessError("agent", method)).toMatch(/agent-scoped/);
  expect(rpcAccessError("acp", method)).toMatch(/operator-only/);
  expect(rpcAccessError("operator", method)).toBeUndefined();
});

it("limits agent tickets to identity-bound methods", () => {
  expect(rpcAccessError("agent", "agents.send")).toBeUndefined();
  expect(rpcAccessError("agent", "agents.messages.ack")).toBeUndefined();
  expect(rpcAccessError("agent", "agents.messages.get")).toMatch(/agent-scoped/);
});

it.each(["0.0.0.0", "::", "192.0.2.1", "127.invalid", ""])(
  "rejects non-loopback bind input %s before initialization", async (host) => {
    await expect(createGateway({ host, port: 0, token: "test-token-0123456789", workspaceRoot: "." }))
      .rejects.toThrow(/loopback/);
  }
);
