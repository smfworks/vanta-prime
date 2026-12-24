import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { handleBotHttp } from "../botHttp.js";
import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
it("executes concurrent prompts with isolated storage, replay, lifecycle and scheduling", async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "execution-"));
  const store = new AgentProfileStore({ workspaceRoot });
  const policy = new PolicyEngine(loadDefaultSettings(workspaceRoot));
  const skills = new SkillRegistry(workspaceRoot, policy);
  const complete = vi.fn(async (req) => {
    const text = req.messages.at(-1).content;
    req.onTextDelta?.(text);
    return { content: text, toolCalls: [] };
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
    const request = async (path: string, body?: object) => {
      const stream = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
      let response: object = {};
      await handleBotHttp(
        Object.assign(stream, {
          url: "/api/bots/v1/" + path,
          method: body ? "POST" : "GET",
        }) as unknown as IncomingMessage,
        handlers,
        () => {},
        (status, body) => {
          response = { status, body };
        }
      );
      return response;
    };
    expect(await request("capabilities?execution=1")).toMatchObject({
      status: 200,
      body: { methods: expect.arrayContaining(["botChat.send", "automations.list"]) },
    });
    expect(
      await request("rpc", {
        id: 1,
        method: "botSessions.create",
        params: { botId: "missing" },
      })
    ).toMatchObject({ status: 404, body: { error: { code: "BOT_NOT_FOUND" } } });
    const [a, b] = await Promise.all(
      ["alpha", "beta"].map(async (botId) => {
        handlers["bots.create"]({
          operationId: botId,
          templateId: "writing-coach",
          profile: { id: botId },
        });
        const { sessionId } = await call("botSessions.create", { botId });
        return { botId, sessionId, prompt: botId + " orchard", clientMessageId: "one" };
      })
    );
    const [one, two] = await Promise.all([
      call("botChat.send", a),
      call("botChat.send", b),
    ]);
    expect(await call("botChat.send", a)).toEqual(one);
    expect(
      await request("rpc", { id: 2, method: "botChat.send", params: a })
    ).toMatchObject({ status: 200, body: { result: one } });
    await vi.waitFor(async () =>
      expect((await call("botChat.status", two)).status).toBe("completed")
    );
    const status = await call("botChat.status", one);
    expect(status.status).toBe("completed");
    expect(JSON.stringify(status.events)).not.toContain("beta orchard");
    expect(complete).toHaveBeenCalledTimes(2);
    const asset = await call("botContext.attach", { ...a, content: "document" });
    for (const assetId of [asset.assetId, status.result.artifact.assetId])
      await expect(call("botAssets.get", { ...b, assetId })).rejects.toThrow();
    await expect(call("botSessions.get", { ...a, botId: "beta" })).rejects.toThrow();
    await expect(call("botChat.cancel", { ...two, runId: one.runId })).rejects.toThrow();
    expect(
      JSON.stringify(await call("botContext.search", { ...b, query: "orchard" }))
    ).not.toContain("alpha orchard");
    const workflowId = "echo.vanta.yaml";
    writeFileSync(
      join(workspaceRoot, workflowId),
      `apiVersion: vanta.workflows/v1
name: echo
version: "1.0.0"
description: Echo input
inputs:
  message:
    type: string
    required: true
capabilities: []
budget:
  profile: local
  maxSteps: 2
  maxDurationMs: 60000
  maxTokens: 1000
steps:
  - id: echo
    name: Echo
    kind: echo
    inputs:
      text: "{{ inputs.message }}"
    outputSchema:
      type: object
      properties:
        text:
          type: string
outputs:
  schema:
    type: object
    properties:
      text:
        type: string
  values:
    text: "{{ steps.echo.outputs.text }}"
`
    );
    await call("botWorkflows.bind", { botId: "alpha", workflowId });
    const record = await call("botWorkflows.run", {
      botId: "alpha",
      workflowId,
      inputs: { message: "local" },
    });
    expect(record).toMatchObject({
      botId: "alpha",
      bindingRevision: 1,
      state: "completed",
      outputs: { text: "local" },
    });
    expect(record.events.at(-1).type).toBe("workflow.completed");
    await expect(
      call("botWorkflows.status", { botId: "beta", runId: record.runId })
    ).rejects.toThrow();
    await expect(
      call("botWorkflows.run", { botId: "beta", workflowId })
    ).rejects.toThrow();
    const job = await call("automations.create", {
      botId: "alpha",
      name: "repeat",
      trigger: { kind: "interval", everySeconds: 60 },
      action: { kind: "prompt", prompt: "scheduled" },
    });
    await expect(
      call("automations.trigger", { botId: "beta", jobId: job.id })
    ).rejects.toThrow();
    const manual = await call("automations.create", {
      botId: "beta",
      name: "scheduled",
      trigger: { kind: "interval", everySeconds: 60 },
      action: { kind: "prompt", prompt: "scheduled" },
    });
    const trigger = { botId: "beta", jobId: manual.id, operationId: "once" };
    expect(await call("automations.trigger", trigger)).toMatchObject({
      status: "completed",
    });
    expect(await call("automations.trigger", trigger)).toMatchObject({
      status: "completed",
    });
    expect(complete).toHaveBeenCalledTimes(3);
    const pending = call("automations.trigger", { botId: "alpha", jobId: job.id });
    const queued = await Promise.all([
      call("botChat.send", { ...a, clientMessageId: "two" }),
      Promise.resolve().then(() =>
        store.bots.transition("pause", { botId: "alpha", expectedRevision: 1 })
      ),
    ]);
    expect((await pending).status).toBe("failed");
    await vi.waitFor(async () =>
      expect((await call("botChat.status", queued[0])).status).toBe("failed")
    );
    for (const status of ["paused", "archived"]) {
      if (status === "archived")
        store.bots.transition("archive", { botId: "alpha", expectedRevision: 2 });
      await expect(
        call("automations.trigger", { botId: "alpha", jobId: job.id })
      ).rejects.toThrow(status);
      await expect(call("botChat.send", a)).rejects.toThrow(status);
    }
    expect(complete).toHaveBeenCalledTimes(3);
  } finally {
    await resources.close();
    skills.close();
    policy.getAuditLog().close();
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
