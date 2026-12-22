import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuditLog,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import { Verifier } from "@vanta-prime/verify";
import {
  AgentRuntime,
  type LlmCompletionResponse,
  type LlmProvider,
  systemAgentContext,
} from "../index.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-runtime-verify-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function settingsAllowRead() {
  return applySettingsPatch(
    loadDefaultSettings(dir),
    {
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
    },
    dir
  );
}

describe("AgentRuntime verification loop", () => {
  it("repairs a failed proposal, re-verifies, and executes with parentProposalId", async () => {
    const settings = settingsAllowRead();
    const audit = new AuditLog(path.join(dir, "audit.db"));
    const policy = new PolicyEngine(settings, { audit });
    const verifier = new Verifier({ policy, workspaceRoot: dir });
    const execute = vi.fn(async (args: Record<string, unknown>) => `read:${String(args.path)}`);

    let calls = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(): Promise<LlmCompletionResponse> {
        calls += 1;
        if (calls === 1) {
          return {
            content: "",
            toolCalls: [{ id: "t1", name: "fs_read", arguments: { path: "" } }],
          };
        }
        if (calls === 2) {
          return {
            content: "",
            toolCalls: [
              { id: "t1-repair", name: "fs_read", arguments: { path: "notes.txt" } },
            ],
          };
        }
        return { content: "done", toolCalls: [] };
      },
    };

    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider,
      policy,
      verifier,
    });
    runtime.registerTool({
      name: "fs_read",
      description: "Read a workspace file",
      requiredCapability: "filesystem.readWorkspace",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      verify(args) {
        if (typeof args.path !== "string" || args.path.length === 0) {
          return { passed: false, reason: "path must be a non-empty string" };
        }
        return { passed: true };
      },
      execute,
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-repair",
      userPrompt: "read notes",
      settings,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toEqual({ path: "notes.txt" });
    expect(result.output).toBe("done");
    expect(result.verifications?.some((item) => item.status === "fail")).toBe(true);
    expect(result.verifications?.some((item) => item.status === "repaired")).toBe(true);
    const repaired = result.verifications?.find((item) => item.status === "repaired");
    expect(repaired?.parentProposalId).toBeTruthy();

    const codes = audit.tail(50).map((event) => event.code);
    expect(codes).toContain("PROPOSAL_CREATED");
    expect(codes).toContain("VERIFY_FAIL");
    expect(codes).toContain("VERIFY_PASS");
    expect(audit.verifyChain()).toMatchObject({ ok: true });
    policy.close();
  });

  it("refuses execution with VERIFY_EXHAUSTED after repairs are exhausted", async () => {
    const settings = settingsAllowRead();
    const audit = new AuditLog(path.join(dir, "audit.db"));
    const policy = new PolicyEngine(settings, { audit });
    const verifier = new Verifier({ policy, workspaceRoot: dir });
    const execute = vi.fn(async () => "should not run");

    const provider: LlmProvider = {
      id: "mock",
      async complete(req): Promise<LlmCompletionResponse> {
        const last = req.messages[req.messages.length - 1];
        if (last?.role === "user" && last.content.includes("independent verifier")) {
          return {
            content: "",
            toolCalls: [{ id: "repair", name: "fs_read", arguments: { path: "" } }],
          };
        }
        if (req.messages.some((message) => message.role === "tool")) {
          return { content: "gave up", toolCalls: [] };
        }
        return {
          content: "",
          toolCalls: [{ id: "t1", name: "fs_read", arguments: { path: "" } }],
        };
      },
    };

    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider,
      policy,
      verifier,
      maxVerificationRepairs: 2,
    });
    runtime.registerTool({
      name: "fs_read",
      description: "Read a workspace file",
      requiredCapability: "filesystem.readWorkspace",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      verify() {
        return { passed: false, reason: "path must be a non-empty string" };
      },
      execute,
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-exhaust",
      userPrompt: "read notes",
      settings,
    });

    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools).toEqual([
      expect.objectContaining({ code: "VERIFY_EXHAUSTED" }),
    ]);
    expect(audit.tail(50).some((event) => event.code === "VERIFY_EXHAUSTED")).toBe(
      true
    );
    expect(audit.verifyChain()).toMatchObject({ ok: true });
    policy.close();
  });

  it("records POST_CHECK_FAIL after execution when no snapshot was taken", async () => {
    const settings = settingsAllowRead();
    const audit = new AuditLog(path.join(dir, "audit.db"));
    const policy = new PolicyEngine(settings, { audit });
    const verifier = new Verifier({ policy, workspaceRoot: dir });
    const execute = vi.fn(async () => "file contents");
    const onPostCheckFailure = vi.fn();

    let calls = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(): Promise<LlmCompletionResponse> {
        calls += 1;
        if (calls === 1) {
          return {
            content: "",
            toolCalls: [
              { id: "t1", name: "fs_read", arguments: { path: "notes.txt" } },
            ],
          };
        }
        return { content: "saw post-check", toolCalls: [] };
      },
    };

    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider,
      policy,
      verifier,
      onPostCheckFailure,
    });
    runtime.registerTool({
      name: "fs_read",
      description: "Read a workspace file",
      requiredCapability: "filesystem.readWorkspace",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      verify() {
        return { passed: true };
      },
      postVerify() {
        return { passed: false, reason: "observed digest mismatch" };
      },
      execute,
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-post",
      userPrompt: "read notes",
      settings,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.output).toBe("saw post-check");
    expect(
      result.verifications?.some((item) => item.status === "post_check_fail")
    ).toBe(true);
    expect(audit.tail(50).some((event) => event.code === "POST_CHECK_FAIL")).toBe(
      true
    );
    expect(onPostCheckFailure).toHaveBeenCalledTimes(1);
    expect(audit.verifyChain()).toMatchObject({ ok: true });
    policy.close();
  });
});
