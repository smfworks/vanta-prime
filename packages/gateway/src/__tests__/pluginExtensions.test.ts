import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGateway, type GatewayHandle } from "../server.js";
import type { LlmCompletionResponse, LlmProvider } from "@vanta-prime/runtime";

const TOKEN = "test-gateway-token-0123456789";

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

class TestClient {
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse;
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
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

function writeToolPlugin(
  root: string,
  options: { id: string; askOnly?: boolean; hook?: string }
): string {
  const pluginDir = path.join(root, options.id);
  const verify = options.askOnly
    ? ""
    : `, verify: [{ name: "text-required", field: "text", assert: "required" }]`;
  const hook = options.hook ?? "pass";
  const entry = `
    export function call(method, params) {
      if (method === "tools.list") {
        return [{
          name: "${options.id.replaceAll(".", "_")}_echo",
          description: "Echo",
          inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
          requiredCapabilities: ["filesystem.readWorkspace"]
          ${verify}
        }];
      }
      if (method === "tools.execute") return { output: "echo:" + String(params.args.text ?? "") };
      if (method === "policyHooks.beforeToolCall") {
        if (${JSON.stringify(hook)} === "block") return { action: "block", reason: "hook-block" };
        if (${JSON.stringify(hook)} === "ask") return { action: "require_approval", reason: "hook-ask" };
        return { action: "pass" };
      }
      if (method === "policyHooks.afterToolCall") {
        if (${JSON.stringify(hook)} === "redact") return { action: "redact", output: "redacted-output" };
        if (${JSON.stringify(hook)} === "block-output") return { action: "block", reason: "no-output" };
        return { action: "pass" };
      }
      throw new Error("Plugin does not implement method '" + method + "'.");
    }
  `;
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  fs.writeFileSync(path.join(pluginDir, "index.js"), entry);
  const sha256 = crypto.createHash("sha256").update(entry).digest("hex");
  const contributes: Record<string, unknown> = {
    tools: [{ name: `${options.id.replaceAll(".", "_")}_echo` }],
  };
  if (options.hook) {
    contributes.policyHooks = [{ id: "guard" }];
  }
  fs.writeFileSync(
    path.join(pluginDir, "vanta-plugin.json"),
    `${JSON.stringify(
      {
        id: options.id,
        version: "1.0.0",
        vantaApi: "^1.0.0",
        entry: "index.js",
        runtime: "process",
        contributes,
        permissions: {
          capabilities: ["filesystem.readWorkspace"],
          network: [],
          secrets: [],
          filesystem: "none",
        },
        integrity: { sha256 },
      },
      null,
      2
    )}\n`
  );
  return pluginDir;
}

let workspace: string;
let home: string;
let handle: GatewayHandle | undefined;
let client: TestClient | undefined;
let executed = 0;

beforeEach(async () => {
  executed = 0;
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-plugin-ext-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-plugin-ext-home-"));
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await handle?.close();
  handle = undefined;
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

async function startGateway(provider?: LlmProvider): Promise<void> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    homeDir: home,
    pluginsDir: path.join(home, "plugins"),
    integrityCheckIntervalMs: 0,
    provider,
  });
  client = await TestClient.connect(handle.port, TOKEN);
}

describe("gateway plugin extension points", () => {
  it("forces ask-only plugin tools through approval even when the capability is allow", async () => {
    const toolName = "example_ask_echo";
    const provider: LlmProvider = {
      id: "mock",
      async complete(): Promise<LlmCompletionResponse> {
        executed += 1;
        if (executed === 1) {
          return {
            content: "",
            toolCalls: [{ id: "t1", name: toolName, arguments: { text: "hi" } }],
          };
        }
        return { content: "done", toolCalls: [] };
      },
    };
    await startGateway(provider);
    await client!.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    const sourceDir = writeToolPlugin(path.join(home, "src"), {
      id: "example.ask",
      askOnly: true,
    });
    await client!.rpc("plugins.install", { sourceDir });
    const enabled = await client!.rpc("plugins.enable", {
      id: "example.ask",
      approvedPermissions: {
        capabilities: ["filesystem.readWorkspace"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
    });
    expect(enabled.result).toMatchObject({ ok: true });

    const prompt = client!.rpc("agent.prompt", {
      sessionId: "plugin-ask",
      prompt: "echo hi",
    });
    let approvalId = "";
    for (let i = 0; i < 40 && !approvalId; i++) {
      const pending = await client!.rpc("approval.list");
      const approvals =
        (pending.result as { approvals?: Array<{ id: string; toolName?: string }> })
          ?.approvals ?? [];
      approvalId = approvals.find((item) => item.toolName === toolName)?.id ?? "";
      if (!approvalId) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(approvalId).toBeTruthy();
    await client!.rpc("approval.respond", { id: approvalId, approved: false });
    const result = await prompt;
    expect(result.error).toBeUndefined();
    const audit = await client!.rpc("audit.tail", { limit: 50 });
    const reasons = JSON.stringify(audit.result);
    expect(reasons).toMatch(/ask-only|APPROVAL_REQUIRED|Approve plugin tool/);
  });

  it("runs a verified plugin tool through policy and audit when approved", async () => {
    let calls = 0;
    const toolName = "example_verified_echo";
    const provider: LlmProvider = {
      id: "mock",
      async complete(): Promise<LlmCompletionResponse> {
        calls += 1;
        if (calls === 1) {
          return {
            content: "",
            toolCalls: [{ id: "t1", name: toolName, arguments: { text: "hi" } }],
          };
        }
        return { content: "tool finished", toolCalls: [] };
      },
    };
    await startGateway(provider);
    await client!.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    const sourceDir = writeToolPlugin(path.join(home, "src"), {
      id: "example.verified",
    });
    await client!.rpc("plugins.install", { sourceDir });
    await client!.rpc("plugins.enable", {
      id: "example.verified",
      approvedPermissions: {
        capabilities: ["filesystem.readWorkspace"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
    });
    const result = await client!.rpc("agent.prompt", {
      sessionId: "plugin-verified",
      prompt: "echo hi",
    });
    expect(result.result).toMatchObject({ output: "tool finished" });
    const audit = await client!.rpc("audit.tail", { limit: 80 });
    const codes = (
      audit.result as { events: Array<{ code?: string; toolName?: string }> }
    ).events.map((event) => `${event.toolName}:${event.code ?? ""}`);
    expect(codes.join(" ")).toMatch(/example_verified_echo/);
  });

  it("lets a plugin policy hook block a tool call", async () => {
    let calls = 0;
    const toolName = "example_hook_echo";
    const provider: LlmProvider = {
      id: "mock",
      async complete(): Promise<LlmCompletionResponse> {
        calls += 1;
        if (calls === 1) {
          return {
            content: "",
            toolCalls: [{ id: "t1", name: toolName, arguments: { text: "hi" } }],
          };
        }
        return { content: "blocked", toolCalls: [] };
      },
    };
    await startGateway(provider);
    await client!.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    const sourceDir = writeToolPlugin(path.join(home, "src"), {
      id: "example.hook",
      hook: "block",
    });
    await client!.rpc("plugins.install", { sourceDir });
    await client!.rpc("plugins.enable", {
      id: "example.hook",
      approvedPermissions: {
        capabilities: ["filesystem.readWorkspace"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
    });
    const result = await client!.rpc("agent.prompt", {
      sessionId: "plugin-hook",
      prompt: "echo hi",
    });
    expect(result.error).toBeUndefined();
    const audit = await client!.rpc("audit.tail", { limit: 80 });
    expect(JSON.stringify(audit.result)).toMatch(/PLUGIN_HOOK_BLOCKED|hook-block/);
  });
});
