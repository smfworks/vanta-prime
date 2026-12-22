import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  AGENT_NOT_FOUND,
  AGENT_PROFILE_CREATED,
  AGENT_PROFILE_DELETED,
  AGENT_PROFILE_DISABLED,
  AGENT_PROFILE_ENABLED,
  AGENT_PROFILE_UPDATED,
  AgentError,
  AgentProfileStore,
} from "../index.js";

let workspace: string;
let audit: AuditLog;
let store: AgentProfileStore;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-agents-"));
  audit = new AuditLog(path.join(workspace, "vanta.db"));
  store = new AgentProfileStore({ workspaceRoot: workspace, audit });
});

afterEach(() => {
  store.close();
  audit.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("AgentProfileStore", () => {
  it("creates, persists, lists, updates, and deletes profiles with audit entries", () => {
    const created = store.create({
      id: "writer",
      name: "Writer",
      description: "Drafts workspace notes.",
      systemPrompt: "You write concise notes.",
      skills: ["note-taking"],
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        "filesystem.writeWorkspace": { enabled: true, approval: "ask" },
      },
    });

    expect(created.id).toBe("writer");
    expect(created.enabled).toBe(true);
    expect(created.workspaceRoot).toBe(
      fs.realpathSync(path.join(workspace, "agents", "writer"))
    );
    expect(created.capabilities["filesystem.writeWorkspace"]?.enabled).toBe(true);
    expect(created.capabilities["shell.localExec"]?.enabled).toBe(false);
    expect(created.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(fs.existsSync(created.workspaceRoot)).toBe(true);

    store.close();
    store = new AgentProfileStore({ workspaceRoot: workspace, audit });
    expect(store.get("writer")?.name).toBe("Writer");
    expect(store.list().map((profile) => profile.id)).toEqual(["writer"]);

    const updated = store.update("writer", {
      description: "Drafts and files workspace notes.",
      skills: ["note-taking", "summarize"],
    });
    expect(updated.description).toBe("Drafts and files workspace notes.");
    expect(updated.skills).toEqual(["note-taking", "summarize"]);
    expect(updated.updatedAt >= created.updatedAt).toBe(true);

    store.disable("writer");
    expect(store.get("writer")?.enabled).toBe(false);
    store.enable("writer");
    expect(store.get("writer")?.enabled).toBe(true);

    store.delete("writer");
    expect(store.get("writer")).toBeUndefined();
    expect(store.list()).toEqual([]);

    const codes = audit.listAll().map((entry) => entry.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        AGENT_PROFILE_CREATED,
        AGENT_PROFILE_UPDATED,
        AGENT_PROFILE_DISABLED,
        AGENT_PROFILE_ENABLED,
        AGENT_PROFILE_DELETED,
      ])
    );
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("rejects unsafe ids and unknown profiles", () => {
    expect(() =>
      store.create({
        id: "../escape",
        name: "Bad",
        description: "nope",
        systemPrompt: "nope",
      })
    ).toThrow(AgentError);

    try {
      store.update("missing", { name: "Nope" });
      throw new Error("expected update to fail");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).code).toBe(AGENT_NOT_FOUND);
    }
  });

  it("refuses overlapping workspace roots across agents", () => {
    store.create({
      id: "alpha",
      name: "Alpha",
      description: "First agent.",
      systemPrompt: "alpha",
    });
    expect(() =>
      store.create({
        id: "beta",
        name: "Beta",
        description: "Second agent.",
        systemPrompt: "beta",
        workspaceRoot: path.join(workspace, "agents", "alpha"),
      })
    ).toThrow(/workspace/i);
  });
});
