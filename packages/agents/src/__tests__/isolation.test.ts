import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import {
  AGENT_CAPABILITY_DENIED,
  AGENT_SKILL_DENIED,
  AGENT_WORKSPACE_VIOLATION,
  AgentError,
  AgentProfileStore,
  assertAgentSkill,
  assertAgentWorkspacePath,
  evaluateAgentCapability,
} from "../index.js";

let workspace: string;
let audit: AuditLog;
let store: AgentProfileStore;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-agents-iso-"));
  audit = new AuditLog(path.join(workspace, "vanta.db"));
  store = new AgentProfileStore({ workspaceRoot: workspace, audit });
});

afterEach(() => {
  store.close();
  audit.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

function enableGlobal(keys: Array<"filesystem.readWorkspace" | "filesystem.writeWorkspace" | "shell.localExec">) {
  let settings = loadDefaultSettings(workspace);
  const capabilities: Record<string, { enabled: boolean; approval: "allow" }> = {};
  for (const key of keys) {
    capabilities[key] = { enabled: true, approval: "allow" };
  }
  settings = applySettingsPatch(settings, { capabilities }, workspace);
  return settings;
}

describe("cross-agent grant and workspace isolation", () => {
  it("denies Agent A a capability granted only to Agent B", () => {
    const settings = enableGlobal([
      "filesystem.readWorkspace",
      "filesystem.writeWorkspace",
    ]);
    const agentA = store.create({
      id: "agent-a",
      name: "Agent A",
      description: "Reader.",
      systemPrompt: "read",
      skills: ["reader-skill"],
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
    });
    store.create({
      id: "agent-b",
      name: "Agent B",
      description: "Writer.",
      systemPrompt: "write",
      skills: ["writer-skill"],
      capabilities: {
        "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
      },
    });

    const allowed = evaluateAgentCapability(
      settings,
      agentA,
      "filesystem.readWorkspace",
      { path: "notes.txt" },
      { audit, sessionId: "iso" }
    );
    expect(allowed.allowed).toBe(true);

    const denied = evaluateAgentCapability(
      settings,
      agentA,
      "filesystem.writeWorkspace",
      { path: "notes.txt", content: "nope" },
      { audit, sessionId: "iso" }
    );
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe(AGENT_CAPABILITY_DENIED);
    expect(
      audit.listAll().some(
        (entry) =>
          entry.code === AGENT_CAPABILITY_DENIED &&
          entry.agentId === "agent-a" &&
          (entry.reason ?? "").includes("filesystem.writeWorkspace")
      )
    ).toBe(true);
  });

  it("never escalates an agent grant beyond global policy or a channel origin grant", () => {
    const settings = enableGlobal(["filesystem.readWorkspace"]);
    const agentA = store.create({
      id: "agent-a",
      name: "Agent A",
      description: "Reader.",
      systemPrompt: "read",
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        "shell.localExec": { enabled: true, approval: "allow" },
      },
    });

    const escalated = evaluateAgentCapability(
      settings,
      agentA,
      "shell.localExec",
      { command: "id" },
      { audit, sessionId: "iso" }
    );
    expect(escalated.allowed).toBe(false);
    expect(escalated.code).toBe(AGENT_CAPABILITY_DENIED);

    const channelDenied = evaluateAgentCapability(
      settings,
      agentA,
      "filesystem.readWorkspace",
      { path: "notes.txt" },
      {
        audit,
        sessionId: "iso",
        origin: "channel:ops",
        channelCapabilities: [],
      }
    );
    expect(channelDenied.allowed).toBe(false);
    expect(channelDenied.code).toBe(AGENT_CAPABILITY_DENIED);
  });

  it("blocks path traversal and symlink escape into another agent workspace", () => {
    const agentA = store.create({
      id: "agent-a",
      name: "Agent A",
      description: "Reader.",
      systemPrompt: "read",
    });
    const agentB = store.create({
      id: "agent-b",
      name: "Agent B",
      description: "Writer.",
      systemPrompt: "write",
    });
    fs.writeFileSync(path.join(agentB.workspaceRoot, "secret.txt"), "b-only\n");
    fs.writeFileSync(path.join(agentA.workspaceRoot, "own.txt"), "a-only\n");

    const own = assertAgentWorkspacePath(agentA, "own.txt", {
      audit,
      sessionId: "iso",
      peerWorkspaceRoots: [agentB.workspaceRoot],
    });
    expect(own).toBe(fs.realpathSync(path.join(agentA.workspaceRoot, "own.txt")));

    expect(() =>
      assertAgentWorkspacePath(agentA, path.join("..", "agent-b", "secret.txt"), {
        audit,
        sessionId: "iso",
        peerWorkspaceRoots: [agentB.workspaceRoot],
      })
    ).toThrow(AgentError);

    const linkPath = path.join(agentA.workspaceRoot, "escape-link");
    fs.symlinkSync(agentB.workspaceRoot, linkPath);
    try {
      assertAgentWorkspacePath(agentA, path.join("escape-link", "secret.txt"), {
        audit,
        sessionId: "iso",
        peerWorkspaceRoots: [agentB.workspaceRoot],
      });
      throw new Error("expected symlink escape to fail");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).code).toBe(AGENT_WORKSPACE_VIOLATION);
    }

    expect(
      audit.listAll().some((entry) => entry.code === AGENT_WORKSPACE_VIOLATION)
    ).toBe(true);
  });

  it("denies loading a skill that is not on the agent allowlist", () => {
    const agentA = store.create({
      id: "agent-a",
      name: "Agent A",
      description: "Reader.",
      systemPrompt: "read",
      skills: ["reader-skill"],
    });
    store.create({
      id: "agent-b",
      name: "Agent B",
      description: "Writer.",
      systemPrompt: "write",
      skills: ["writer-skill"],
    });

    expect(assertAgentSkill(agentA, "reader-skill", { audit, sessionId: "iso" })).toBe(
      "reader-skill"
    );

    try {
      assertAgentSkill(agentA, "writer-skill", { audit, sessionId: "iso" });
      throw new Error("expected skill deny");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).code).toBe(AGENT_SKILL_DENIED);
    }
    expect(
      audit.listAll().some(
        (entry) =>
          entry.code === AGENT_SKILL_DENIED && entry.agentId === "agent-a"
      )
    ).toBe(true);
  });
});
