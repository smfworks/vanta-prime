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
