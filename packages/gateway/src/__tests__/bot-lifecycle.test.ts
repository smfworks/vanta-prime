import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AgentProfileStore, AgentRouter } from "@vanta-prime/agents";
import { botHandlers } from "../botHandlers.js";
import { resolvePromptAgent, ensureSystemAgentProfiles } from "../agentTurn.js";

it("never falls back from explicit scope and restores to paused", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "bot-lifecycle-"));
  const store = new AgentProfileStore({ workspaceRoot });
  try {
    ensureSystemAgentProfiles(store, workspaceRoot);
    const router = new AgentRouter({ store });
    const resolve = (botId?: string) =>
      resolvePromptAgent({
        store,
        workspaceRoot,
        router,
        origin: "operator",
        botId,
      });
    expect(resolve().id).toBe("primary");
    for (const id of ["missing", "cron", ""])
      expect(() => resolve(id)).toThrow();
    const handlers = botHandlers(store.bots);
    const botId = "writer";
    handlers["bots.create"]({
      operationId: "create",
      templateId: "writing-coach",
      profile: { id: botId },
    });
    expect(resolve(botId).id).toBe(botId);
    handlers["bots.pause"]({ botId, expectedRevision: 1 });
    expect(() => resolve(botId)).toThrow(/paused/);
    handlers["bots.archive"]({ botId, expectedRevision: 2 });
    expect(() => resolve(botId)).toThrow(/archived/);
    expect(() => store.enable(botId)).toThrow();
    expect(store.bots.list()).toHaveLength(1);
    expect(
      handlers["bots.restore"]({ botId, expectedRevision: 3 }),
    ).toMatchObject({
      agent: { enabled: false },
      metadata: { status: "paused" },
    });
    handlers["bots.resume"]({ botId, expectedRevision: 4 });
    expect(resolve(botId).enabled).toBe(true);
  } finally {
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
