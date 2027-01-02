import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeAgentCapabilities, type AgentProfile } from "@vanta-prime/agents";
import {
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
  type CapabilityKey,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { Verifier } from "@vanta-prime/verify";
import {
  AgentRuntime,
  agentContextFromProfile,
  systemAgentContext,
  type AgentContext,
  type ChatMessage,
  type LlmProvider,
  type RegisteredTool,
  type RunTurnParams,
  type ToolCall,
  type ToolExecutionContext,
} from "../index.js";

const ALLOW = { enabled: true, approval: "allow" as const };
const CAPS: CapabilityKey[] = [
  "filesystem.readWorkspace",
  "filesystem.writeWorkspace",
  "shell.localExec",
  "memory.autoPersist",
  "network.outboundHttp",
  "browser.automation",
  "subagents.spawn",
];

let root: string;
let own: string;
let peer: string;
let settings: VantaSecuritySettings;
let policy: PolicyEngine;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vp-a2-")));
  own = path.join(root, "agents", "alpha");
  peer = path.join(root, "agents", "peer");
  fs.mkdirSync(own, { recursive: true });
  fs.mkdirSync(peer, { recursive: true });
  settings = applySettingsPatch(
    loadDefaultSettings(root),
    {
      capabilities: Object.fromEntries(CAPS.map((key) => [key, ALLOW])),
      network: { allowlist: ["example.com"] },
    },
    root
  );
  policy = new PolicyEngine(settings);
});

afterEach(() => {
  policy.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "alpha",
    name: "alpha",
    description: "",
    systemPrompt: "test",
    skills: ["allowed-skill"],
    capabilities: normalizeAgentCapabilities(
      Object.fromEntries(CAPS.map((key) => [key, ALLOW]))
    ),
    workspaceRoot: own,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function isolated(p = profile(), relay?: AgentContext["relay"]): AgentContext {
  return agentContextFromProfile({
    profile: p,
    backendWorkspaceRoot: root,
    peerWorkspaceRoots: [peer],
    isolate: true,
    relay,
  });
}

function system(): AgentContext {
  return systemAgentContext({ agentId: "primary", workspaceRoot: root, settings });
}

function timeoutError(): Error {
  const err = new Error("This operation was aborted");
  err.name = "AbortError";
  return err;
}

function call(name: string, args: Record<string, unknown>, id = "call-1"): ToolCall {
  return { id, name, arguments: args };
}

/** Issues `first`, answers repair prompts with `repair`, then stops. */
function scripted(first: ToolCall[], repair?: ToolCall) {
  const requests: ChatMessage[] = [];
  const repairs: ChatMessage[][] = [];
  const provider: LlmProvider = {
    id: "mock",
    async complete(req) {
      const snapshot = structuredClone(req.messages);
      requests.push(snapshot);
      const last = snapshot[snapshot.length - 1];
      if (last.role === "user" && last.content.includes("independent verifier")) {
        repairs.push(snapshot);
        return { content: "", toolCalls: repair ? [repair] : [] };
      }
      if (requests.length === 1) return { content: "", toolCalls: first };
      return { content: "done", toolCalls: [] };
    },
  };
  const results = () =>
    requests[requests.length - 1].filter((message) => message.role === "tool");
  return { provider, requests, repairs, results };
}

function tool(overrides: Partial<RegisteredTool> & Pick<RegisteredTool, "execute">): RegisteredTool {
  return {
    name: "fs_read",
    description: "test tool",
    requiredCapability: "filesystem.readWorkspace",
    parameters: { type: "object", properties: {} },
    ...overrides,
  };
}

const rejectEmpty: RegisteredTool["verify"] = (args) =>
  args.path || args.name
    ? { passed: true }
    : { passed: false, reason: "Argument must be a non-empty string." };

async function run(
  registered: RegisteredTool,
  provider: LlmProvider,
  opts: { verify?: boolean; params?: Partial<RunTurnParams> } = {}
) {
  const runtime = new AgentRuntime({
    workspaceRoot: root,
    model: "mock",
    provider,
    policy,
    verifier: opts.verify ? new Verifier({ policy, workspaceRoot: root }) : undefined,
  });
  runtime.registerTool(registered);
  return runtime.runTurn({
    sessionId: "s-a2",
    agentContext: isolated(),
    userPrompt: "go",
    settings,
    ...opts.params,
  });
}

const readShared = async (args: Record<string, unknown>) =>
  fs.promises.readFile(path.resolve(root, String(args.path)), "utf8");

describe("timeout retry confinement", () => {
  it("never returns gateway root content for a missing deadline.txt", async () => {
    fs.writeFileSync(path.join(root, "deadline.txt"), "GATEWAY-ROOT-CONTENT");
    const execute = vi.fn(readShared);
    const script = scripted([call("fs_read", { path: "deadline.txt" })]);
    const result = await run(tool({ execute }), script.provider);
    expect(JSON.stringify(script.results())).not.toContain("GATEWAY-ROOT-CONTENT");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.toolErrors?.[0]?.failureClass).toBe("bad_input");
  });

  it("reuses confined arguments and agentContext on retry", async () => {
    fs.writeFileSync(path.join(root, "notes.txt"), "GATEWAY-ROOT-CONTENT");
    fs.writeFileSync(path.join(own, "notes.txt"), "own-content");
    const seen: Array<{ args: Record<string, unknown>; ctx: ToolExecutionContext }> = [];
    const execute = async (args: Record<string, unknown>, ctx: ToolExecutionContext) => {
      seen.push({ args: { ...args }, ctx });
      if (seen.length === 1) throw timeoutError();
      return readShared(args);
    };
    const agentContext = isolated();
    const script = scripted([call("fs_read", { path: "notes.txt" })]);
    await run(tool({ execute, verify: rejectEmpty }), script.provider, {
      verify: true,
      params: { agentContext },
    });
    expect(seen).toHaveLength(2);
    expect(seen[0].args).toEqual({ path: path.join("agents", "alpha", "notes.txt") });
    expect(seen[1].args).toEqual(seen[0].args);
    expect(seen[1].ctx.agentContext).toBe(agentContext);
    expect(seen[1].ctx.proposalId).toBe(seen[0].ctx.proposalId);
    expect(seen[1].ctx.verificationTicket).toEqual(seen[0].ctx.verificationTicket);
    expect(script.results()[0].content).toBe("own-content");
  });

  it("does not let the first attempt mutate the retried arguments", async () => {
    const seen: unknown[] = [];
    const execute = async (args: Record<string, unknown>) => {
      seen.push(args.path);
      if (seen.length === 1) {
        args.path = "notes.txt";
        throw timeoutError();
      }
      return "ok";
    };
    const script = scripted([call("fs_read", { path: "notes.txt" })]);
    await run(tool({ execute }), script.provider);
    expect(seen).toEqual([
      path.join("agents", "alpha", "notes.txt"),
      path.join("agents", "alpha", "notes.txt"),
    ]);
  });

  it("rechecks isolation before retrying", async () => {
    const target = path.join(own, "notes.txt");
    fs.writeFileSync(target, "own");
    fs.writeFileSync(path.join(peer, "file"), "peer");
    const execute = vi.fn(async () => {
      if (execute.mock.calls.length === 1) {
        fs.rmSync(target);
        fs.symlinkSync(path.join(peer, "file"), target);
        throw timeoutError();
      }
      return "retried";
    });
    const script = scripted([call("fs_read", { path: "notes.txt" })]);
    const result = await run(tool({ execute }), script.provider);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.blockedTools[0]?.code).toBe("AGENT_WORKSPACE_VIOLATION");
    expect(script.results()).toHaveLength(1);
  });
});

describe("blind retry for non-idempotent tools", () => {
  const cases: Array<[string, CapabilityKey | undefined]> = [
    ["fs_write", "filesystem.writeWorkspace"],
    ["shell_exec", "shell.localExec"],
    ["memory_write", "memory.autoPersist"],
    ["subagent_spawn", "subagents.spawn"],
    ["browser_click", "browser.automation"],
    ["custom_send", undefined],
  ];

  it.each(cases)("executes %s exactly once after a timeout", async (name, capability) => {
    const execute = vi.fn(async () => {
      throw timeoutError();
    });
    const script = scripted([call(name, { path: "out.txt" })]);
    const result = await run(
      tool({ name, requiredCapability: capability, execute }),
      script.provider,
      { params: { agentContext: system() } }
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.toolErrors?.[0]).toMatchObject({
      failureClass: "timeout",
      fallback: { retryable: false, maxFallbacks: 0 },
    });
  });

  it("honors an explicit non-idempotent declaration", async () => {
    const execute = vi.fn(async () => {
      throw timeoutError();
    });
    const declared = { ...tool({ execute }), idempotent: false };
    await run(declared, scripted([call("fs_read", { path: "a.txt" })]).provider, {
      params: { agentContext: system() },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("does not re-execute a tool when a later hook times out", async () => {
    const execute = vi.fn(async () => "ok");
    let hooks = 0;
    await run(tool({ execute }), scripted([call("fs_read", { path: "a.txt" })]).provider, {
      params: {
        agentContext: system(),
        turnHooks: {
          afterToolExecute: () => {
            hooks += 1;
            if (hooks === 1) throw timeoutError();
          },
        },
      },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("isolation of final and repaired arguments", () => {
  it("blocks a repaired ../peer/file that escapes isolation", async () => {
    // Leave isolation as the only barrier so the runtime check is exercised.
    policy.unregisterHook("builtin.workspace-confinement");
    const execute = vi.fn(async () => "escaped");
    const script = scripted([call("fs_read", { path: "" })], call("fs_read", { path: "../peer/file" }, "r1"));
    const result = await run(tool({ execute, verify: rejectEmpty }), script.provider, { verify: true });
    expect(script.repairs).toHaveLength(1);
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools).toEqual([
      expect.objectContaining({ toolName: "fs_read", code: "AGENT_WORKSPACE_VIOLATION" }),
    ]);
    expect(script.results()).toHaveLength(1);
    expect(script.results()[0].toolCallId).toBe("call-1");
  });

  it("blocks a repaired path into a nested peer workspace under default policy", async () => {
    const execute = vi.fn(async () => "escaped");
    const script = scripted(
      [call("fs_read", { path: "" })],
      call("fs_read", { path: "agents/peer/file" }, "r1")
    );
    const result = await run(tool({ execute, verify: rejectEmpty }), script.provider, {
      verify: true,
      params: { agentContext: { ...system(), peerWorkspaceRoots: [peer] } },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("AGENT_WORKSPACE_VIOLATION");
  });

  it("blocks a repaired skill name outside the agent allowlist", async () => {
    const execute = vi.fn(async () => "loaded");
    const script = scripted(
      [call("skill_load", { name: "" })],
      call("skill_load", { name: "other-skill" }, "r1")
    );
    const result = await run(
      tool({ name: "skill_load", execute, verify: rejectEmpty }),
      script.provider,
      { verify: true }
    );
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("AGENT_SKILL_DENIED");
  });

  it("requires per-agent approval again for repaired arguments", async () => {
    const p = profile();
    p.capabilities["filesystem.readWorkspace"] = { enabled: true, approval: "ask" };
    const requestApproval = vi.fn(async () => requestApproval.mock.calls.length === 1);
    const execute = vi.fn(async () => "ran");
    const script = scripted([call("fs_read", { path: "" })], call("fs_read", { path: "b.txt" }, "r1"));
    const result = await run(tool({ execute, verify: rejectEmpty }), script.provider, {
      verify: true,
      params: { agentContext: isolated(p), requestApproval },
    });
    expect(requestApproval).toHaveBeenCalledTimes(2);
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("APPROVAL_REQUIRED");
  });

  it("blocks arguments a policy hook moved outside isolation", async () => {
    policy.registerHook({
      id: "test.modify",
      priority: 100,
      beforeToolCall: async (ctx) => ({
        action: "modify",
        patchedArgs: { ...ctx.args, path: "../peer/file" },
      }),
    });
    const execute = vi.fn(async () => "escaped");
    const result = await run(tool({ execute }), scripted([call("fs_read", { path: "a.txt" })]).provider);
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("AGENT_WORKSPACE_VIOLATION");
  });

  it("blocks arguments a turn hook moved outside isolation", async () => {
    const execute = vi.fn(async () => "escaped");
    const result = await run(tool({ execute }), scripted([call("fs_read", { path: "a.txt" })]).provider, {
      params: {
        turnHooks: {
          beforeToolExecute: ({ args }) => {
            args.path = "../peer/file";
          },
        },
      },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("AGENT_WORKSPACE_VIOLATION");
  });
});

describe("multi-capability agent checks", () => {
  const caps: CapabilityKey[] = [
    "browser.automation",
    "network.outboundHttp",
    "filesystem.writeWorkspace",
  ];
  const screenshot = (execute: RegisteredTool["execute"], extra: Partial<RegisteredTool> = {}) =>
    tool({
      name: "browser_screenshot",
      requiredCapability: "browser.automation",
      requiredCapabilities: caps,
      execute,
      ...extra,
    });
  const shot = () => scripted([call("browser_screenshot", { path: "shot.png" })]);

  it("blocks browser_screenshot without a write grant", async () => {
    const p = profile();
    p.capabilities["filesystem.writeWorkspace"] = { enabled: false, approval: "ask" };
    const execute = vi.fn(async () => "saved");
    const result = await run(screenshot(execute), shot().provider, {
      params: { agentContext: isolated(p) },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]).toMatchObject({
      code: "AGENT_CAPABILITY_DENIED",
      reason: expect.stringContaining("filesystem.writeWorkspace"),
    });
  });

  it("checks tools that declare only requiredCapabilities", async () => {
    const p = profile();
    p.capabilities["filesystem.writeWorkspace"] = { enabled: false, approval: "ask" };
    const execute = vi.fn(async () => "saved");
    const result = await run(
      screenshot(execute, { requiredCapability: undefined }),
      shot().provider,
      { params: { agentContext: isolated(p) } }
    );
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("AGENT_CAPABILITY_DENIED");
  });

  it("checks every capability on relayed turns", async () => {
    const p = profile({ messaging: { allowedRelayCapabilities: ["browser.automation"] } });
    const execute = vi.fn(async () => "saved");
    const result = await run(screenshot(execute), shot().provider, {
      params: { agentContext: isolated(p, { senderOrigin: "agent:peer" }) },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("AGENT_RELAY_CAPABILITY_DENIED");
  });

  it("asks for approval when a secondary capability is ask-only", async () => {
    const p = profile();
    p.capabilities["filesystem.writeWorkspace"] = { enabled: true, approval: "ask" };
    const execute = vi.fn(async () => "saved");
    const result = await run(screenshot(execute), shot().provider, {
      params: { agentContext: isolated(p) },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("APPROVAL_REQUIRED");
  });

  it("runs the tool when every capability is granted", async () => {
    const execute = vi.fn(async () => "saved");
    const result = await run(screenshot(execute), shot().provider);
    expect(result.blockedTools).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("repair request shape", () => {
  it("answers the pending tool call before the repair prompt", async () => {
    const execute = vi.fn(async () => "ok");
    const script = scripted([call("fs_read", { path: "" })], call("fs_read", { path: "a.txt" }, "r1"));
    await run(tool({ execute, verify: rejectEmpty }), script.provider, {
      verify: true,
      params: { agentContext: system() },
    });
    const repair = script.repairs[0];
    expect(repair.at(-1)?.role).toBe("user");
    expect(repair.at(-2)).toMatchObject({ role: "tool", toolCallId: "call-1" });
    expect(repair.at(-2)?.content).toContain("VERIFY_FAIL");
    expect(repair.at(-3)?.role).toBe("assistant");
    // The placeholder stays out of the real transcript.
    expect(script.results()).toEqual([{ role: "tool", toolCallId: "call-1", content: "ok" }]);
  });

  it("answers every unanswered call in a parallel batch exactly once", async () => {
    const execute = vi.fn(async () => "ok");
    const script = scripted(
      [
        call("fs_read", { path: "a.txt" }, "c1"),
        call("fs_read", { path: "" }, "c2"),
        call("fs_read", { path: "c.txt" }, "c3"),
      ],
      call("fs_read", { path: "b.txt" }, "r1")
    );
    await run(tool({ execute, verify: rejectEmpty }), script.provider, {
      verify: true,
      params: { agentContext: system() },
    });
    const answered = script.repairs[0].filter((m) => m.role === "tool");
    expect(answered.map((m) => m.toolCallId)).toEqual(["c1", "c2", "c3"]);
    expect(answered[0].content).toBe("ok");
    expect(answered[1].content).toContain("VERIFY_FAIL");
    expect(script.results().map((m) => m.content)).toEqual(["ok", "ok", "ok"]);
  });
});
