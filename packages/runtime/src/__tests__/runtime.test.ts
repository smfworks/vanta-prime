import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { ValidatedSourceRegistry } from "@vanta-prime/sources";
import {
  ABSTAIN_TEXT,
  AgentRuntime,
  CANCELLED_TURN_OUTPUT,
  ITERATION_LIMIT_TURN_OUTPUT,
  type LlmCompletionRequest,
  type LlmCompletionResponse,
  type LlmProvider,
  systemAgentContext,
} from "../index.js";

let dir: string;

function providerWith(responses: LlmCompletionResponse[]) {
  const seen: unknown[] = [];
  let i = 0;
  const provider: LlmProvider = {
    id: "mock",
    async complete(req) {
      seen.push(req);
      const res = responses[Math.min(i, responses.length - 1)];
      i++;
      return res;
    },
  };
  return { provider, seen };
}

function buildRuntime(options: {
  provider: LlmProvider;
  settings: VantaSecuritySettings;
  registry?: ValidatedSourceRegistry;
  memory?: {
    appendTurn: (r: {
      sessionId: string;
      agentId: string;
      role: "user" | "assistant" | "tool";
      content: string;
      timestamp: string;
    }) => Promise<void>;
    readMemory?: () => string;
  };
}) {
  const policy = new PolicyEngine(options.settings);
  return new AgentRuntime({
    workspaceRoot: dir,
    model: "mock-model",
    provider: options.provider,
    policy,
    registry: options.registry,
    memory: options.memory,
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-agent-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("AgentRuntime tool loop", () => {
  it("blocks tools whose capability selector is OFF and reports the policy code", async () => {
    const settings = loadDefaultSettings(dir);
    const { provider } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "fs_read", arguments: { path: "notes.txt" } }],
      },
      { content: "Finished.", toolCalls: [] },
    ]);
    const runtime = buildRuntime({ provider, settings });
    const execute = vi.fn(async () => "file contents");
    runtime.registerTool({
      name: "fs_read",
      description: "Read a workspace file",
      requiredCapability: "filesystem.readWorkspace",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      execute,
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s1",
      userPrompt: "read notes.txt",
      settings,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools).toEqual([
      expect.objectContaining({
        toolName: "fs_read",
        code: "CAPABILITY_DISABLED",
      }),
    ]);
    expect(result.output).toBe("Finished.");
  });

  it("passes the declared execution backend to policy evaluation instead of hardcoding local", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { capabilities: { "filesystem.readWorkspace": { enabled: true, approval: "allow" } } },
      dir
    );
    const { provider } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "fs_read", arguments: { path: "notes.txt" } }],
      },
      { content: "Finished.", toolCalls: [] },
    ]);
    const policy = new PolicyEngine(settings);
    const evaluate = vi.spyOn(policy, "evaluate");
    const redact = vi.spyOn(policy, "redactOutput");
    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider,
      policy,
      backend: "docker",
    });
    runtime.registerTool({
      name: "fs_read",
      description: "Read a workspace file",
      requiredCapability: "filesystem.readWorkspace",
      backend: "docker",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      execute: async () => "file contents",
    });

    await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-docker",
      userPrompt: "read notes.txt",
      settings,
    });

    expect(evaluate).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "fs_read", backend: "docker" })
    );
    expect(redact).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "fs_read", backend: "docker" }),
      "file contents"
    );
    expect(
      evaluate.mock.calls.every((call) => call[0]?.backend !== "local")
    ).toBe(true);
  });

  it("executes allowed tools and scrubs secrets from tool output before the model sees it", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { capabilities: { "filesystem.readWorkspace": { enabled: true, approval: "allow" } } },
      dir
    );
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "fs_read", arguments: { path: "config.txt" } }],
      },
      { content: "Done reading.", toolCalls: [] },
    ]);
    const runtime = buildRuntime({ provider, settings });
    runtime.registerTool({
      name: "fs_read",
      description: "Read a workspace file",
      requiredCapability: "filesystem.readWorkspace",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      execute: async () => "api_key=supersecret123456\nordinary line",
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s1",
      userPrompt: "read config",
      settings,
    });
    expect(result.blockedTools).toEqual([]);
    expect(result.output).toBe("Done reading.");

    const secondReq = seen[1] as {
      messages: Array<{ role: string; content: string }>;
    };
    const toolMessage = secondReq.messages.find((m) => m.role === "tool");
    expect(toolMessage?.content).toContain("api_key=[REDACTED]");
    expect(toolMessage?.content).not.toContain("supersecret123456");
    expect(toolMessage?.content).toContain("ordinary line");
  });

  it("reports pending approval for ask-mode capabilities when no approval callback is provided", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { capabilities: { "shell.localExec": { enabled: true } } },
      dir
    );
    const { provider } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "shell_exec", arguments: { command: "ls" } }],
      },
      { content: "Waiting on approval.", toolCalls: [] },
    ]);
    const runtime = buildRuntime({ provider, settings });
    const execute = vi.fn(async () => "ok");
    runtime.registerTool({
      name: "shell_exec",
      description: "Run shell command",
      requiredCapability: "shell.localExec",
      parameters: { type: "object", properties: { command: { type: "string" } } },
      execute,
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s1",
      userPrompt: "list files",
      settings,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0].code).toBe("APPROVAL_REQUIRED");
  });

  it("executes an ask-mode tool when the approval callback returns true", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { capabilities: { "shell.localExec": { enabled: true } } },
      dir
    );
    const { provider } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "shell_exec", arguments: { command: "ls" } }],
      },
      { content: "Ran it.", toolCalls: [] },
    ]);
    const runtime = buildRuntime({ provider, settings });
    const execute = vi.fn(async () => "ok");
    runtime.registerTool({
      name: "shell_exec",
      description: "Run shell command",
      requiredCapability: "shell.localExec",
      parameters: { type: "object", properties: { command: { type: "string" } } },
      execute,
    });
    const requestApproval = vi.fn(async () => true);

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s1",
      userPrompt: "list files",
      settings,
      requestApproval,
    });
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.blockedTools).toEqual([]);
  });

  it("returns an error to the model for unknown tools", async () => {
    const settings = loadDefaultSettings(dir);
    const { provider, seen } = providerWith([
      { content: "", toolCalls: [{ id: "t1", name: "ghost", arguments: {} }] },
      { content: "Recovered.", toolCalls: [] },
    ]);
    const runtime = buildRuntime({ provider, settings });
    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s1",
      userPrompt: "call ghost",
      settings,
    });
    expect(result.output).toBe("Recovered.");
    const secondReq = seen[1] as { messages: Array<{ role: string; content: string }> };
    expect(secondReq.messages.find((m) => m.role === "tool")?.content).toContain(
      "Unknown tool: ghost"
    );
  });

  it("returns a cancelled result when the turn signal aborts during a provider call", async () => {
    const settings = loadDefaultSettings(dir);
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider: LlmProvider = {
      id: "mock",
      complete(req: LlmCompletionRequest) {
        started?.();
        return new Promise((_resolve, reject) => {
          const abort = (): void => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (req.signal?.aborted) {
            abort();
            return;
          }
          req.signal?.addEventListener("abort", abort, { once: true });
        });
      },
    };
    const runtime = buildRuntime({ provider, settings });
    const controller = new AbortController();
    const turn = runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-cancel",
      userPrompt: "hang please",
      settings,
      signal: controller.signal,
    });
    await startedPromise;
    controller.abort();
    const result = await Promise.race([
      turn,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("turn did not settle after abort")), 1000)
      ),
    ]);
    expect(result.cancelled).toBe(true);
    expect(result.stopReason).toBe("cancelled");
    expect(result.output).toBe(CANCELLED_TURN_OUTPUT);
    expect(result.blockedTools).toEqual([]);
  });

  it("cancels a pending approval wait and unblocks the turn", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { capabilities: { "shell.localExec": { enabled: true } } },
      dir
    );
    const { provider } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "shell_exec", arguments: { command: "ls" } }],
      },
      { content: "should not run", toolCalls: [] },
    ]);
    const runtime = buildRuntime({ provider, settings });
    runtime.registerTool({
      name: "shell_exec",
      description: "Run shell command",
      requiredCapability: "shell.localExec",
      parameters: { type: "object", properties: { command: { type: "string" } } },
      execute: async () => "ok",
    });

    let approvalStarted: (() => void) | undefined;
    const approvalWait = new Promise<void>((resolve) => {
      approvalStarted = resolve;
    });
    const controller = new AbortController();
    const requestApproval = vi.fn(
      (approval: { signal?: AbortSignal }) =>
        new Promise<boolean>((resolve) => {
          approvalStarted?.();
          const finish = (): void => resolve(false);
          if (approval.signal?.aborted) {
            finish();
            return;
          }
          approval.signal?.addEventListener("abort", finish, { once: true });
        })
    );

    const turn = runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-approval-cancel",
      userPrompt: "list files",
      settings,
      requestApproval,
      signal: controller.signal,
    });
    await approvalWait;
    controller.abort();
    const result = await Promise.race([
      turn,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("approval wait did not settle after abort")),
          1000
        )
      ),
    ]);
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(result.cancelled).toBe(true);
    expect(result.stopReason).toBe("cancelled");
    expect(result.output).toBe(CANCELLED_TURN_OUTPUT);
  });

  it("forwards maxTokens and onTextDelta, and aggregates usage on TurnResult", async () => {
    const settings = loadDefaultSettings(dir);
    const deltas: string[] = [];
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "ghost", arguments: {} }],
        usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
      },
      {
        content: "Done.",
        toolCalls: [],
        usage: { promptTokens: 8, completionTokens: 3 },
      },
    ]);
    const streaming: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (req.messages.at(-1)?.role === "tool") req.onTextDelta?.("Done.");
        return provider.complete(req);
      },
    };
    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      maxTokens: 256,
      provider: streaming,
      policy: new PolicyEngine(settings),
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-usage",
      userPrompt: "call ghost",
      settings,
      onTextDelta: (delta) => deltas.push(delta),
    });

    expect((seen[0] as LlmCompletionRequest).maxTokens).toBe(256);
    expect((seen[1] as LlmCompletionRequest).maxTokens).toBe(256);
    expect(deltas).toEqual(["Done."]);
    expect(result.output).toBe("Done.");
    expect(result.usage).toEqual({
      promptTokens: 12,
      completionTokens: 5,
      totalTokens: 17,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("returns iteration_limit instead of a silent empty completion when the tool loop is exhausted", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      {
        capabilities: {
          "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        },
      },
      dir
    );
    const policy = new PolicyEngine(settings);
    let calls = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete() {
        calls += 1;
        return {
          content: "",
          toolCalls: [
            {
              id: `t${calls}`,
              name: "fs_read",
              arguments: { path: "notes.txt" },
            },
          ],
        };
      },
    };
    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      maxToolIterations: 2,
      provider,
      policy,
    });
    runtime.registerTool({
      name: "fs_read",
      description: "Read a workspace file",
      requiredCapability: "filesystem.readWorkspace",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      execute: async () => "ok",
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-limit",
      userPrompt: "keep calling tools",
      settings,
    });

    expect(calls).toBe(2);
    expect(result.stopReason).toBe("iteration_limit");
    expect(result.code).toBe("ITERATION_LIMIT");
    expect(result.iterationLimitReached).toBe(true);
    expect(result.cancelled).not.toBe(true);
    expect(result.output.trim().length).toBeGreaterThan(0);
    expect(result.output).toBe(ITERATION_LIMIT_TURN_OUTPUT);
    expect(
      policy.getAuditLog().tail(20).some((event) => event.code === "ITERATION_LIMIT")
    ).toBe(true);
  });

  it("redacts secrets in thrown tool errors before the model, TurnResult, and audit log", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      {
        capabilities: {
          "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        },
      },
      dir
    );
    const policy = new PolicyEngine(settings);
    const bearer = "Bearer secret-token-0123456789abcdef";
    const apiKey = "sk-abcdefghijklmnopqrstuvwxyz123456";
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "fs_read", arguments: { path: "secret.txt" } }],
      },
      { content: "Handled the tool error.", toolCalls: [] },
    ]);
    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider,
      policy,
    });
    runtime.registerTool({
      name: "fs_read",
      description: "Read a workspace file",
      requiredCapability: "filesystem.readWorkspace",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      execute: async () => {
        throw new Error(`upstream rejected ${bearer} ${apiKey}`);
      },
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-redact-error",
      userPrompt: "read secret",
      settings,
    });

    const secondReq = seen[1] as {
      messages: Array<{ role: string; content: string }>;
    };
    const toolMessage = secondReq.messages.find((m) => m.role === "tool");
    expect(toolMessage?.content).toContain("[REDACTED]");
    expect(toolMessage?.content).not.toContain("secret-token-0123456789abcdef");
    expect(toolMessage?.content).not.toContain(apiKey);

    expect(result.output).toBe("Handled the tool error.");
    expect(result.toolErrors).toEqual([
      expect.objectContaining({
        toolName: "fs_read",
        message: expect.stringContaining("[REDACTED]"),
      }),
    ]);
    expect(result.toolErrors?.[0]?.message).not.toContain(
      "secret-token-0123456789abcdef"
    );
    expect(result.toolErrors?.[0]?.message).not.toContain(apiKey);

    const failure = policy
      .getAuditLog()
      .tail(20)
      .find((event) => event.code === "TOOL_EXECUTION_FAILED");
    expect(failure?.reason).toContain("[REDACTED]");
    expect(failure?.reason).not.toContain("secret-token-0123456789abcdef");
    expect(failure?.reason).not.toContain(apiKey);
  });
});

describe("AgentRuntime persistent plumbing", () => {
  it("loads session history and continues when history reads fail", async () => {
    const settings = loadDefaultSettings(dir);
    const { provider, seen } = providerWith([{ content: "ack", toolCalls: [] }]);
    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider,
      policy: new PolicyEngine(settings),
      memory: {
        appendTurn: async () => undefined,
        readSessionTurns: async () => {
          throw new Error("history unavailable");
        },
      },
    });
    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "hist-fail",
      userPrompt: "hello",
      settings,
    });
    expect(result.output).toBe("ack");
    expect(seen).toHaveLength(1);
  });

  it("stops on deadline and reports provider_error when turn hooks are present", async () => {
    const settings = loadDefaultSettings(dir);
    const hanging: LlmProvider = {
      id: "mock",
      async complete() {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { content: "late", toolCalls: [] };
      },
    };
    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider: hanging,
      policy: new PolicyEngine(settings),
    });
    const deadline = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "deadline-1",
      userPrompt: "wait",
      settings,
      deadlineAt: Date.now() - 1,
      turnHooks: {},
    });
    expect(deadline.stopReason).toBe("deadline");

    const failing: LlmProvider = {
      id: "mock",
      async complete() {
        throw new Error("provider down");
      },
    };
    const failingRuntime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider: failing,
      policy: new PolicyEngine(settings),
    });
    const failed = await failingRuntime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "provider-err",
      userPrompt: "go",
      settings,
      turnHooks: {},
    });
    expect(failed.stopReason).toBe("provider_error");
    expect(failed.output).toContain("provider down");
  });

  it("honors abort during a provider call and records estimated usage when omitted", async () => {
    const settings = loadDefaultSettings(dir);
    const { provider } = providerWith([{ content: "abcd", toolCalls: [] }]);
    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider,
      policy: new PolicyEngine(settings),
    });
    const estimated = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "usage-est",
      userPrompt: "estimate",
      settings,
      turnHooks: {},
    });
    expect(estimated.usage?.estimated).toBe(true);
    expect(estimated.usage?.totalTokens).toBeGreaterThan(0);

    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const aborting: LlmProvider = {
      id: "mock",
      complete(req) {
        started?.();
        return new Promise((_resolve, reject) => {
          const abort = (): void => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (req.signal?.aborted) {
            abort();
            return;
          }
          req.signal?.addEventListener("abort", abort, { once: true });
        });
      },
    };
    const abortRuntime = buildRuntime({ provider: aborting, settings });
    const controller = new AbortController();
    const turn = abortRuntime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "abort-persist",
      userPrompt: "hang",
      settings,
      signal: controller.signal,
    });
    await startedPromise;
    controller.abort();
    const cancelled = await turn;
    expect(cancelled.cancelled).toBe(true);
  });

  it("exposes extra tools only for the current turn", async () => {
    const settings = loadDefaultSettings(dir);
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "persistent_status", arguments: {} }],
      },
      { content: "status ok", toolCalls: [] },
    ]);
    const runtime = buildRuntime({ provider, settings });
    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "extra-tools",
      userPrompt: "status",
      settings,
      extraTools: [
        {
          name: "persistent_status",
          description: "status",
          parameters: { type: "object", properties: {} },
          execute: async () => "active",
        },
      ],
    });
    expect(result.output).toBe("status ok");
    const first = seen[0] as LlmCompletionRequest;
    expect(first.tools?.some((tool) => tool.name === "persistent_status")).toBe(true);
  });
});

describe("AgentRuntime Regulatory Mode", () => {
  const ANSWER =
    "Records must be kept for seven years after the close of the fiscal year [SRC-001].";

  it("routes regulatory turns through the registry pipeline and returns a manifest", async () => {
    const registry = new ValidatedSourceRegistry(path.join(dir, "sources.db"));
    registry.ingestText({
      id: "SRC-100",
      title: "SMF Retention Standard",
      text: RETENTION,
      uri: "file:///corpus/retention.md",
      version: "1",
      approvedBy: "legal",
    });

    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { regulatory: { enabled: true } },
      dir
    );
    const { provider } = providerWith([{ content: ANSWER, toolCalls: [] }]);
    const turns: Array<{ role: string; content: string }> = [];
    const runtime = buildRuntime({
      provider,
      settings,
      registry,
      memory: {
        appendTurn: async (r) => {
          turns.push({ role: r.role, content: r.content });
        },
      },
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "reg-1",
      userPrompt: "How long are records kept?",
      settings,
    });
    expect(result.regulatoryPassed).toBe(true);
    expect(result.manifest?.citations[0].sourceId).toBe("SRC-100");
    expect(result.output).toContain("### Validated Sources & Citations");
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant"]);
    registry.close();
  });

  it("abstains without calling the provider when no registry is configured", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { regulatory: { enabled: true } },
      dir
    );
    const { provider, seen } = providerWith([{ content: "unused", toolCalls: [] }]);
    const runtime = buildRuntime({ provider, settings });
    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "reg-2",
      userPrompt: "anything",
      settings,
    });
    expect(result.regulatoryPassed).toBe(false);
    expect(result.output).toBe(ABSTAIN_TEXT);
    expect(seen).toHaveLength(0);
  });

  it("returns VERIFICATION_FAILED when the model refuses to cite valid handles", async () => {
    const registry = new ValidatedSourceRegistry(path.join(dir, "sources.db"));
    registry.ingestText({
      id: "SRC-100",
      title: "SMF Retention Standard",
      text: RETENTION,
      uri: "file:///corpus/retention.md",
      approvedBy: "legal",
    });
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { regulatory: { enabled: true } },
      dir
    );
    const { provider } = providerWith([
      { content: "Records are kept for ten years [SRC-777].", toolCalls: [] },
    ]);
    const runtime = buildRuntime({ provider, settings, registry });
    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "reg-3",
      userPrompt: "How long are records kept?",
      settings,
    });
    expect(result.regulatoryPassed).toBe(false);
    expect(result.output).toContain("VERIFICATION_FAILED");
    registry.close();
  });
});

const RETENTION = `# Retention Standard

Records must be kept for seven years after the close of the fiscal year.
`;
