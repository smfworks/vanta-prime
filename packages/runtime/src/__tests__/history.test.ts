import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PolicyEngine,
  loadDefaultSettings,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { MemoryStore } from "@vanta-prime/memory";
import {
  AgentRuntime,
  type ChatMessage,
  type LlmCompletionRequest,
  type LlmProvider,
  systemAgentContext,
} from "../index.js";

let dir: string;
let store: MemoryStore;

function capturingProvider(reply: string) {
  const seen: LlmCompletionRequest[] = [];
  const provider: LlmProvider = {
    id: "history-mock",
    async complete(req) {
      seen.push({
        ...req,
        messages: req.messages.map((message) => ({ ...message })),
      });
      return { content: reply, toolCalls: [] };
    },
  };
  return { provider, seen };
}

function buildRuntime(
  provider: LlmProvider,
  settings: VantaSecuritySettings,
  historyBudget?: { maxTurns?: number; maxChars?: number }
) {
  const policy = new PolicyEngine(settings);
  store = new MemoryStore(dir, policy);
  return new AgentRuntime({
    workspaceRoot: dir,
    model: "mock-model",
    provider,
    policy,
    memory: store,
    historyBudget,
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-history-"));
});

afterEach(() => {
  store?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("multi-turn conversation history", () => {
  it("loads the first turn into the second turn's model messages", async () => {
    const settings = loadDefaultSettings(dir);
    const first = capturingProvider("Noted the archive window.");
    const runtime = buildRuntime(first.provider, settings);
    await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "hist-1",
      userPrompt: "Remember the archive window is Q3.",
      settings,
    });

    const second = capturingProvider("The archive window is Q3.");
    const followUp = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider: second.provider,
      policy: new PolicyEngine(settings),
      memory: store,
    });
    await followUp.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "hist-1",
      userPrompt: "What archive window did I mention?",
      settings,
    });

    const messages = second.seen[0]?.messages ?? [];
    const roles = messages.map((message: ChatMessage) => message.role);
    expect(roles[0]).toBe("system");
    expect(messages.some((message) => message.content.includes("archive window is Q3"))).toBe(
      true
    );
    expect(messages.some((message) => message.content.includes("Noted the archive window."))).toBe(
      true
    );
    const currentUserTurns = messages.filter(
      (message) =>
        message.role === "user" &&
        message.content === "What archive window did I mention?"
    );
    expect(currentUserTurns).toHaveLength(1);
    expect(messages.at(-1)).toMatchObject({
      role: "user",
      content: "What archive window did I mention?",
    });
  });

  it("trims the oldest turns when the history budget is exceeded", async () => {
    const settings = loadDefaultSettings(dir);
    const { provider, seen } = capturingProvider("ack");
    const runtime = buildRuntime(provider, settings, { maxTurns: 2, maxChars: 10_000 });

    await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "hist-2",
      userPrompt: "first-turn-marker",
      settings,
    });
    await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "hist-2",
      userPrompt: "second-turn-marker",
      settings,
    });
    await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "hist-2",
      userPrompt: "third-turn-marker",
      settings,
    });

    const last = seen.at(-1)?.messages ?? [];
    const joined = last.map((message) => message.content).join("\n");
    expect(joined).toContain("second-turn-marker");
    expect(joined).toContain("third-turn-marker");
    expect(joined).not.toContain("first-turn-marker");
  });
});
