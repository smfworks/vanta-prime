import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
  method?: string;
  params?: Record<string, unknown>;
}

class TestClient {
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();
  public events: RpcResponse[] = [];

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse;
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
      } else if (typeof msg.method === "string") {
        this.events.push(msg);
      }
    });
  }

  static connect(port: number, token: string): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
    return new Promise((resolve, reject) => {
      ws.once("open", () => resolve(new TestClient(ws)));
      ws.once("error", reject);
    });
  }

  rpc(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

function skillMarkdown(name: string, description: string, body = "Do the work."): string {
  return `---
name: ${name}
description: ${description}
allowed-tools: fs_read
metadata:
  author: docs
---

${body}
`;
}

function writeSkill(root: string, name: string, contents: string): void {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, "SKILL.md"), contents);
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 2500
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for gateway skill reload");
}

let workspace: string;
let home: string;
let handle: GatewayHandle | undefined;
let client: TestClient | undefined;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-skills-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-home-"));
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await handle?.close();
  handle = undefined;
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

describe("gateway skill discovery RPCs", () => {
  it("returns layered skills, shadowed entries, invalid skills, and roots", async () => {
    const bundled = path.join(home, "bundled-skills");
    const user = path.join(home, "skills");
    const workspaceSkills = path.join(workspace, "skills");
    const agent = path.join(home, "agent-skills");
    writeSkill(bundled, "shared-skill", skillMarkdown("shared-skill", "Bundled copy."));
    writeSkill(user, "shared-skill", skillMarkdown("shared-skill", "User copy."));
    writeSkill(
      workspaceSkills,
      "shared-skill",
      skillMarkdown("shared-skill", "Workspace copy.")
    );
    writeSkill(workspaceSkills, "broken", "not a skill");

    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      homeDir: home,
      bundledSkillsDir: bundled,
      agentSkillsDir: agent,
      integrityCheckIntervalMs: 0,
      skillWatchDebounceMs: 50,
    });
    client = await TestClient.connect(handle.port, TOKEN);

    const listed = await client.rpc("skills.list");
    expect(listed.error).toBeUndefined();
    const snapshot = listed.result as {
      skills: Array<{
        name: string;
        layer: string;
        allowedTools: string[];
        metadata?: Record<string, unknown>;
        shadowed: Array<{ layer: string; path: string; description: string }>;
      }>;
      invalidSkills: Array<{ name: string; layer: string; path: string; errors: string[] }>;
      roots: Array<{ layer: string; path: string; present: boolean }>;
    };
    const shared = snapshot.skills.find((skill) => skill.name === "shared-skill");
    expect(shared).toMatchObject({
      layer: "workspace",
      allowedTools: ["fs_read"],
    });
    expect(shared?.metadata?.author).toBe("docs");
    expect(shared?.shadowed.map((entry) => entry.layer)).toEqual(["bundled", "user"]);
    expect(snapshot.invalidSkills).toEqual([
      expect.objectContaining({
        name: "broken",
        layer: "workspace",
      }),
    ]);
    expect(snapshot.invalidSkills[0]?.errors.length).toBeGreaterThan(0);
    expect(snapshot.roots.map((root) => root.layer)).toEqual([
      "bundled",
      "user",
      "workspace",
      "agent",
    ]);
    expect(snapshot.roots.find((root) => root.layer === "agent")?.present).toBe(false);

    const validated = await client.rpc("skills.validate");
    expect(validated.error).toBeUndefined();
    expect(validated.result).toMatchObject({ ok: false });

    const viewed = await client.rpc("skills.get", { name: "shared-skill" });
    expect(viewed.error).toBeUndefined();
    expect(viewed.result).toMatchObject({
      name: "shared-skill",
      layer: "workspace",
      invalid: false,
    });
    expect(String((viewed.result as { raw: string }).raw)).toContain("Workspace copy.");

    const draftOk = await client.rpc("skills.validate", {
      name: "draft-skill",
      content: skillMarkdown("draft-skill", "Draft skill."),
    });
    expect(draftOk.result).toMatchObject({ ok: true, name: "draft-skill" });

    const draftBad = await client.rpc("skills.validate", {
      name: "draft-skill",
      content: "not a skill",
    });
    expect(draftBad.result).toMatchObject({ ok: false });

    const draftSecret = await client.rpc("skills.validate", {
      name: "leaky-skill",
      content: skillMarkdown(
        "leaky-skill",
        "Contains a secret.",
        "Use sk-abcdefghijklmnopqrstuvwxyz1234 in requests."
      ),
    });
    expect((draftSecret.result as { ok: boolean; errors: string[] }).ok).toBe(false);
    expect(
      (draftSecret.result as { errors: string[] }).errors.join(" ")
    ).toMatch(/secret/i);
  });

  it("saves a workspace skill through the self-modify gate, snapshot store, and restore path", async () => {
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
      skillWatchDebounceMs: 50,
    });
    client = await TestClient.connect(handle.port, TOKEN);

    const denied = await client.rpc("skills.save", {
      name: "release-notes",
      content: skillMarkdown("release-notes", "Draft release notes."),
    });
    expect(denied.result).toMatchObject({ saved: false });
    expect(String((denied.result as { blockedReason?: string }).blockedReason)).toMatch(
      /skills\.selfModify/
    );

    await client.rpc("settings.setCapability", {
      key: "skills.selfModify",
      enabled: true,
      approval: "allow",
    });

    const invalid = await client.rpc("skills.save", {
      name: "release-notes",
      content: "not a skill",
    });
    expect(invalid.result).toMatchObject({
      saved: false,
      code: "SKILL_VALIDATION_FAILED",
    });

    const saved = await client.rpc("skills.save", {
      name: "release-notes",
      content: skillMarkdown("release-notes", "Draft release notes."),
    });
    expect(saved.error).toBeUndefined();
    expect(saved.result).toMatchObject({
      saved: true,
      path: "skills/release-notes/SKILL.md",
    });
    const snapshotId = (saved.result as { snapshotId?: string }).snapshotId;
    expect(snapshotId).toBeTruthy();
    expect(
      fs.readFileSync(path.join(workspace, "skills", "release-notes", "SKILL.md"), "utf8")
    ).toContain("Draft release notes.");

    const listed = await client.rpc("skills.list");
    expect(
      (listed.result as { skills: Array<{ name: string }> }).skills.map((skill) => skill.name)
    ).toContain("release-notes");

    const snaps = await client.rpc("snapshot.list");
    expect(
      (snaps.result as { snapshots: Array<{ id: string; path: string }> }).snapshots.some(
        (snapshot) => snapshot.id === snapshotId
      )
    ).toBe(true);

    const audit = await client.rpc("audit.tail", { limit: 50 });
    const events = (
      audit.result as { events: Array<{ toolName: string; code?: string }> }
    ).events;
    expect(events.some((event) => event.code === "VERIFY_PASS")).toBe(true);
    expect(events.some((event) => event.toolName === "skill_write")).toBe(true);

    const restored = await client.rpc("snapshot.restore", { snapshotId });
    expect(restored.result).toMatchObject({ restored: true });
    expect(
      fs.existsSync(path.join(workspace, "skills", "release-notes", "SKILL.md"))
    ).toBe(false);
  });

  it("requires operator approval when skills.selfModify is set to ask", async () => {
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      approvalTimeoutMs: 4000,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port, TOKEN);
    await client.rpc("settings.setCapability", {
      key: "skills.selfModify",
      enabled: true,
      approval: "ask",
    });

    const pending = client.rpc("skills.save", {
      name: "release-notes",
      content: skillMarkdown("release-notes", "Needs approval."),
    });
    await waitUntil(() =>
      client!.events.some((event) => event.params?.event === "approval.requested")
    );
    const approvalEvent = client.events.find(
      (event) => event.params?.event === "approval.requested"
    );
    const approval = approvalEvent?.params?.approval as { id: string } | undefined;
    expect(approval?.id).toBeTruthy();
    await client.rpc("approval.respond", { id: approval!.id, approved: true });
    const saved = await pending;
    expect(saved.result).toMatchObject({ saved: true });
  });

  it("hot-reloads skills over the watch loop and reports them on skills.list", async () => {
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
      skillWatchDebounceMs: 50,
    });
    client = await TestClient.connect(handle.port, TOKEN);

    writeSkill(
      path.join(workspace, "skills"),
      "release-notes",
      skillMarkdown("release-notes", "Hot reloaded skill.")
    );

    await waitUntil(() =>
      client!.events.some((event) => event.params?.event === "skillsChanged")
    );
    const listed = await client.rpc("skills.list");
    const snapshot = listed.result as {
      skills: Array<{ name: string; description: string; layer: string }>;
    };
    expect(snapshot.skills).toEqual([
      expect.objectContaining({
        name: "release-notes",
        description: "Hot reloaded skill.",
        layer: "workspace",
      }),
    ]);
  });
});
