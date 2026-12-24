import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentProfileStore,
  AgentRouter,
  assertAgentWorkspacePath,
} from "@vanta-prime/agents";
import {
  ensureSystemAgentProfiles,
  resolvePromptAgent,
  peerWorkspaceRoots,
} from "../agentTurn.js";
it("keeps primary and cron while denying explicit unknown routing and peer files", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "legacy-"));
  const store = new AgentProfileStore({ workspaceRoot });
  try {
    ensureSystemAgentProfiles(store, workspaceRoot);
    const input = {
      store,
      workspaceRoot,
      router: new AgentRouter({ store }),
      origin: "operator",
    };
    expect(resolvePromptAgent(input).id).toBe("primary");
    expect(store.require("cron").enabled).toBe(true);
    for (const botId of ["missing", "cron", "", null])
      expect(() => resolvePromptAgent({ ...input, botId })).toThrow();
    store.bots.create({
      operationId: "create",
      templateId: "writing-coach",
      profile: { id: "alpha" },
    });
    for (const id of ["primary", "cron"])
      for (const file of ["agents/alpha/doc", ".bot-data/alpha/vanta.db"])
        expect(() =>
          assertAgentWorkspacePath(store.require(id), file, {
            peerWorkspaceRoots: peerWorkspaceRoots(store, id),
          })
        ).toThrow();
  } finally {
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
