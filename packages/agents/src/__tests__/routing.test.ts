import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  AGENT_DISABLED,
  AGENT_NOT_FOUND,
  AGENT_ROUTE_RESOLVED,
  NO_MATCHING_ROUTE,
  AgentError,
  AgentProfileStore,
  AgentRouter,
} from "../index.js";

let workspace: string;
let audit: AuditLog;
let store: AgentProfileStore;
let router: AgentRouter;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-agents-route-"));
  audit = new AuditLog(path.join(workspace, "vanta.db"));
  store = new AgentProfileStore({ workspaceRoot: workspace, audit });
  router = new AgentRouter({ store, audit });
  store.create({
    id: "ops",
    name: "Ops",
    description: "Handles operations traffic.",
    systemPrompt: "ops",
  });
  store.create({
    id: "research",
    name: "Research",
    description: "Handles research traffic.",
    systemPrompt: "research",
  });
  store.create({
    id: "fallback",
    name: "Fallback",
    description: "Default agent.",
    systemPrompt: "fallback",
  });
});

afterEach(() => {
  store.close();
  audit.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("AgentRouter", () => {
  it("selects the lowest priority number and breaks ties by rule id", () => {
    router.setRules([
      {
        id: "rule-b",
        priority: 10,
        match: { origin: "channel:ops" },
        targetAgentId: "research",
        enabled: true,
      },
      {
        id: "rule-a",
        priority: 10,
        match: { origin: "channel:ops" },
        targetAgentId: "ops",
        enabled: true,
      },
      {
        id: "rule-high",
        priority: 1,
        match: { origin: "channel:ops", topic: "alerts" },
        targetAgentId: "ops",
        enabled: true,
      },
      {
        id: "rule-default",
        priority: 100,
        match: { default: true },
        targetAgentId: "fallback",
        enabled: true,
      },
    ]);

    const specific = router.resolve({
      origin: "channel:ops",
      channelId: "ops",
      topic: "alerts",
    });
    expect(specific.profile.id).toBe("ops");
    expect(specific.ruleId).toBe("rule-high");

    const tied = router.resolve({ origin: "channel:ops", topic: "status" });
    expect(tied.profile.id).toBe("ops");
    expect(tied.ruleId).toBe("rule-a");

    const fallback = router.resolve({ origin: "operator", topic: "other" });
    expect(fallback.profile.id).toBe("fallback");
    expect(fallback.ruleId).toBe("rule-default");
    expect(fallback.decision.immutable).toBe(true);

    expect(
      audit.listAll().some((entry) => entry.code === AGENT_ROUTE_RESOLVED)
    ).toBe(true);
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("fails closed when no route matches or the target is missing or disabled", () => {
    router.setRules([
      {
        id: "ops-only",
        priority: 1,
        match: { channelId: "ops" },
        targetAgentId: "ops",
        enabled: true,
      },
    ]);

    try {
      router.resolve({ origin: "operator", topic: "hello" });
      throw new Error("expected no matching route");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).code).toBe(NO_MATCHING_ROUTE);
    }

    store.disable("ops");
    try {
      router.resolve({ channelId: "ops" });
      throw new Error("expected disabled agent");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).code).toBe(AGENT_DISABLED);
    }

    store.enable("ops");
    router.setRules([
      {
        id: "ghost",
        priority: 1,
        match: { default: true },
        targetAgentId: "missing-agent",
        enabled: true,
      },
    ]);
    try {
      router.resolve({ origin: "operator" });
      throw new Error("expected missing agent");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).code).toBe(AGENT_NOT_FOUND);
    }
  });
});
