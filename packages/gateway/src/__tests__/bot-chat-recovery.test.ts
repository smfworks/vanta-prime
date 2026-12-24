import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProfileStore } from "@vanta-prime/agents";
import { PolicyEngine, loadDefaultSettings } from "@vanta-prime/policy";
import { AgentRuntime } from "@vanta-prime/runtime";
import { SkillRegistry } from "@vanta-prime/skills";
import { Verifier } from "@vanta-prime/verify";
import { BotResources } from "../botResources.js";
import { ensureSystemAgentProfiles } from "../agentTurn.js";
import { botHandlers } from "../botHandlers.js";
it("resumes and stops a scoped run even when the provider ignores abort", async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "execution-"));
  const store = new AgentProfileStore({ workspaceRoot });
  const policy = new PolicyEngine(loadDefaultSettings(workspaceRoot));
  const skills = new SkillRegistry(workspaceRoot, policy);
  const complete = vi.fn(async (req) => {
    const text = req.messages.at(-1).content;
    req.onTextDelta?.(text);
    return new Promise<never>(() => {});
  });
  const runtime = new AgentRuntime({
    workspaceRoot,
    policy,
    model: "test",
    provider: { id: "test", complete },
  });
  const resources = new BotResources({
    store,
    policy,
    runtime,
    skills,
    integrity: () => {},
    registry: undefined,
    verifier: undefined,
    embedder: () => [1, 0],
    workflow: () => ({
      workspaceRoot,
      policy,
      audit: policy.getAuditLog(),
      verifier: new Verifier({ policy, workspaceRoot }),
    }),
  });
  const handlers = botHandlers(store.bots, resources);
  const call = (method: string, params: Record<string, unknown>) =>
    resources.handle(method, params) as Promise<Record<string, any>>;
  try {
    ensureSystemAgentProfiles(store, workspaceRoot);

    const botId = "alpha";
    handlers["bots.create"]({
      operationId: botId,
      templateId: "writing-coach",
      profile: { id: botId },
    });
    const { sessionId } = await call("botSessions.create", { botId });
    const input = { botId, sessionId, prompt: "partial", clientMessageId: "once" };
    const run = await call("botChat.send", input);
    await vi.waitFor(async () =>
      expect((await call("botChat.reconcile", run)).events).toContainEqual(
        expect.objectContaining({ type: "chat.delta", payload: { delta: "partial" } })
      )
    );
    expect(await call("botChat.send", input)).toEqual(run);
    await call("botChat.cancel", run);
    await vi.waitFor(async () =>
      expect((await call("botChat.status", run)).status).toBe("cancelled")
    );
    expect((await call("botSessions.get", run)).turns.at(-1)).toMatchObject({
      content: "partial",
      cancelled: true,
    });
    expect(complete).toHaveBeenCalledTimes(1);
    const branch = await call("botSessions.branch", { ...run, beforeIndex: 0 });
    expect((await call("botSessions.get", branch)).turns).toHaveLength(0);
    expect(
      (await call("botSessions.search", { ...run, transcript: true, query: "partial" })).hits
    ).toHaveLength(2);
    expect((await call("botSessions.export", { ...run, format: "markdown" })).content).toContain(
      "## assistant"
    );
  } finally {
    await resources.close();
    skills.close();
    policy.getAuditLog().close();
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
