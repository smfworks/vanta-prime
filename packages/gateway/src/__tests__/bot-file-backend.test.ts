import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentProfileStore } from "@vanta-prime/agents";
import { LocalBackend, type BrowserAutomation } from "@vanta-prime/backends";
import { PolicyEngine, applySettingsPatch, loadDefaultSettings } from "@vanta-prime/policy";
import { AgentRuntime, type LlmCompletionRequest, type ToolCall } from "@vanta-prime/runtime";
import { SkillRegistry } from "@vanta-prime/skills";
import { SnapshotStore, Verifier } from "@vanta-prime/verify";
import { contextForProfile, ensureSystemAgentProfiles } from "../agentTurn.js";
import { BotResources } from "../botResources.js";
import { registerCoreTools, type ToolSurfaceServices } from "../tools.js";

const ALLOW = { enabled: true, approval: "allow" as const };
const FILE_CAPS = {
  "filesystem.readWorkspace": ALLOW,
  "filesystem.writeWorkspace": ALLOW,
  "filesystem.deleteWorkspace": ALLOW,
};

let root: string;
let store: AgentProfileStore;
let policy: PolicyEngine;
let skills: SkillRegistry;
let shared: LocalBackend;
let runtime: AgentRuntime;
let resources: BotResources;
let snapshots: SnapshotStore;
let screenshot: ReturnType<typeof vi.fn>;
let script: ToolCall[];
let repair: ToolCall | undefined;
let results: string[];
let seq = 0;

const rpc = (method: string, params: Record<string, unknown>) =>
  resources.handle(method, params) as Promise<Record<string, any>>;

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vp-botfs-")));
  const settings = applySettingsPatch(
    loadDefaultSettings(root),
    {
      capabilities: {
        ...FILE_CAPS,
        "browser.automation": ALLOW,
        "network.outboundHttp": ALLOW,
      },
      network: { allowlist: ["example.com"] },
    },
    root
  );
  store = new AgentProfileStore({ workspaceRoot: root });
  ensureSystemAgentProfiles(store, root);
  policy = new PolicyEngine(settings);
  skills = new SkillRegistry(root, policy);
  const verifier = new Verifier({ policy, workspaceRoot: root });
  snapshots = new SnapshotStore({ workspaceRoot: root, auditLog: policy.getAuditLog() });
  script = [];
  repair = undefined;
  results = [];
  runtime = new AgentRuntime({
    workspaceRoot: root,
    policy,
    model: "test",
    verifier,
    provider: {
      id: "test",
      async complete(req: LlmCompletionRequest) {
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") {
          results = req.messages.filter((m) => m.role === "tool").map((m) => m.content);
          return { content: "done", toolCalls: [] };
        }
        if (last.content.includes("independent verifier")) {
          return { content: "", toolCalls: repair ? [repair] : [] };
        }
        return { content: "", toolCalls: script };
      },
    },
  });
  shared = new LocalBackend();
  await shared.init(root);
  screenshot = vi.fn(async () => new Uint8Array([1, 2, 3]));
  registerCoreTools(
    runtime,
    shared,
    { screenshot } as unknown as BrowserAutomation,
    { skills, snapshots, workspaceRoot: root, verifier, policy } as unknown as ToolSurfaceServices
  );
  resources = new BotResources({
    store,
    policy,
    runtime,
    skills,
    integrity: () => {},
    registry: undefined,
    verifier,
    embedder: () => [1, 0],
    workflow: () => ({ workspaceRoot: root, policy, audit: policy.getAuditLog(), verifier }),
  });
  for (const id of ["alpha", "peer"]) {
    store.bots.create({
      operationId: id,
      templateId: "writing-coach",
      profile: { id, capabilities: FILE_CAPS },
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await resources.close();
  skills.close();
  policy.close();
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const home = (id: string) => store.require(id).workspaceRoot;

async function botTurn(botId: string, ...calls: Array<[string, Record<string, unknown>]>) {
  script = calls.map(([name, args], i) => ({ id: `c${i}`, name, arguments: args }));
  results = [];
  const { sessionId } = await rpc("botSessions.create", { botId });
  const run = await rpc("botChat.send", {
    botId,
    sessionId,
    prompt: "go",
    clientMessageId: `m${++seq}`,
  });
  await vi.waitFor(
    async () => expect((await rpc("botChat.status", run)).status).toBe("completed"),
    { timeout: 10_000 }
  );
  return results;
}

describe("per-bot file backend", () => {
  it("never returns gateway root content when a bot reads a missing deadline.txt", async () => {
    fs.writeFileSync(path.join(root, "deadline.txt"), "GATEWAY-ROOT-CONTENT");
    const [out] = await botTurn("alpha", ["fs_read", { path: "deadline.txt" }]);
    expect(out).not.toContain("GATEWAY-ROOT-CONTENT");
    expect(JSON.parse(out)).toMatchObject({ failureClass: "bad_input" });
  });

  it("serves each bot from a backend rooted in its own workspace", async () => {
    const sharedRead = vi.spyOn(shared, "readFile");
    const sharedWrite = vi.spyOn(shared, "writeFile");
    const sharedDelete = vi.spyOn(shared, "deleteFile");
    const init = vi.spyOn(LocalBackend.prototype, "init");
    fs.writeFileSync(path.join(root, "notes.txt"), "GATEWAY-ROOT-CONTENT");

    const [written, read] = await botTurn(
      "alpha",
      ["fs_write", { path: "notes.txt", content: "alpha notes" }],
      ["fs_read", { path: "notes.txt" }]
    );
    expect(JSON.parse(written)).toMatchObject({
      written: true,
      path: "notes.txt",
      postCheck: { ok: true, path: "notes.txt" },
    });
    expect(read).toBe("alpha notes");
    expect(fs.readFileSync(path.join(home("alpha"), "notes.txt"), "utf8")).toBe("alpha notes");
    expect(fs.readFileSync(path.join(root, "notes.txt"), "utf8")).toBe("GATEWAY-ROOT-CONTENT");
    expect(snapshots.listSnapshots().map((s) => s.path)).toEqual(["agents/alpha/notes.txt"]);

    const [missing] = await botTurn("peer", ["fs_read", { path: "notes.txt" }]);
    expect(missing).not.toContain("alpha notes");
    expect(missing).not.toContain("GATEWAY-ROOT-CONTENT");

    const [deleted] = await botTurn("alpha", ["fs_delete", { path: "notes.txt" }]);
    expect(JSON.parse(deleted)).toEqual({ deleted: true, path: "notes.txt" });
    expect(fs.existsSync(path.join(home("alpha"), "notes.txt"))).toBe(false);

    expect(sharedRead).not.toHaveBeenCalled();
    expect(sharedWrite).not.toHaveBeenCalled();
    expect(sharedDelete).not.toHaveBeenCalled();
    expect(init.mock.calls.map(([dir]) => dir)).toEqual(
      expect.arrayContaining([home("alpha"), home("peer")])
    );
  });

  it("keeps a timed-out bot read inside the bot workspace", async () => {
    fs.writeFileSync(path.join(root, "notes.txt"), "GATEWAY-ROOT-CONTENT");
    fs.writeFileSync(path.join(home("alpha"), "notes.txt"), "alpha notes");
    const err = Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    vi.spyOn(LocalBackend.prototype, "readFile").mockRejectedValueOnce(err);
    expect(await botTurn("alpha", ["fs_read", { path: "notes.txt" }])).toEqual(["alpha notes"]);
  });

  it("blocks a repaired escape into a peer workspace", async () => {
    fs.writeFileSync(path.join(home("peer"), "file"), "PEER-CONTENT");
    repair = { id: "r", name: "fs_read", arguments: { path: "../peer/file" } };
    const [out] = await botTurn("alpha", ["fs_read", { path: "" }]);
    expect(out).not.toContain("PEER-CONTENT");
    expect(JSON.parse(out)).toMatchObject({ blocked: true, code: "AGENT_WORKSPACE_VIOLATION" });
  });

  it("blocks the core browser_screenshot tool without an agent write grant", async () => {
    const profile = store.update("alpha", {
      capabilities: { "browser.automation": ALLOW, "network.outboundHttp": ALLOW },
    });
    script = [{ id: "s", name: "browser_screenshot", arguments: { path: "shot.png" } }];
    const result = await runtime.runTurn({
      sessionId: "legacy",
      agentContext: contextForProfile({ store, profile, backendWorkspaceRoot: root }),
      userPrompt: "go",
      settings: policy.getSettings(),
    });
    expect(screenshot).not.toHaveBeenCalled();
    expect(result.blockedTools[0]?.code).toBe("AGENT_CAPABILITY_DENIED");
  });
});
