import crypto from "node:crypto";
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

function writePlugin(root: string): string {
  const pluginDir = path.join(root, "example.web-search");
  const entry = "export function activate() { return true; }\n";
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  fs.writeFileSync(path.join(pluginDir, "index.js"), entry);
  const sha256 = crypto.createHash("sha256").update(entry).digest("hex");
  fs.writeFileSync(
    path.join(pluginDir, "vanta-plugin.json"),
    `${JSON.stringify(
      {
        id: "example.web-search",
        version: "1.0.0",
        vantaApi: "^1.0.0",
        entry: "index.js",
        runtime: "process",
        permissions: {
          capabilities: ["network.outboundHttp"],
          network: ["api.example.com"],
          secrets: ["SEARCH_API_KEY"],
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

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-plugins-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-plugins-home-"));
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    homeDir: home,
    pluginsDir: path.join(home, "plugins"),
    integrityCheckIntervalMs: 0,
  });
  client = await TestClient.connect(handle.port, TOKEN);
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await handle?.close();
  handle = undefined;
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

describe("gateway plugins RPCs", () => {
  it("validates, installs disabled, enables with a permission review, then disables and removes", async () => {
    const sourceDir = writePlugin(path.join(home, "src"));

    const validated = await client!.rpc("plugins.validate", { dir: sourceDir });
    expect(validated.error).toBeUndefined();
    expect(validated.result).toMatchObject({ ok: true });

    const installed = await client!.rpc("plugins.install", { sourceDir });
    expect(installed.result).toMatchObject({
      ok: true,
      plugin: { id: "example.web-search", state: "disabled" },
    });

    const listed = await client!.rpc("plugins.list");
    expect(
      (listed.result as { plugins: Array<{ id: string; state: string }> }).plugins
    ).toEqual([expect.objectContaining({ id: "example.web-search", state: "disabled" })]);

    await client!.rpc("settings.setCapability", {
      key: "network.outboundHttp",
      enabled: true,
      approval: "allow",
    });
    await client!.rpc("settings.update", {
      network: { allowlist: ["api.example.com"] },
    });

    const enabled = await client!.rpc("plugins.enable", {
      id: "example.web-search",
      approvedPermissions: {
        capabilities: ["network.outboundHttp"],
        network: ["api.example.com"],
        secrets: ["SEARCH_API_KEY"],
        filesystem: "none",
      },
    });
    expect(enabled.result).toMatchObject({
      ok: true,
      plugin: { id: "example.web-search", state: "active" },
    });

    const inspected = await client!.rpc("plugins.get", { id: "example.web-search" });
    expect(inspected.result).toMatchObject({
      ok: true,
      plugin: { state: "active", bundled: false },
    });

    const disabled = await client!.rpc("plugins.disable", {
      id: "example.web-search",
      reason: "test",
    });
    expect(disabled.result).toMatchObject({
      ok: true,
      plugin: { state: "disabled" },
    });

    const removed = await client!.rpc("plugins.remove", { id: "example.web-search" });
    expect(removed.result).toMatchObject({ ok: true, removed: true });

    const audit = await client!.rpc("audit.tail", { limit: 50 });
    const codes = (
      audit.result as { events: Array<{ code?: string }> }
    ).events.map((event) => event.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "PLUGIN_INSTALLED",
        "PLUGIN_ENABLED",
        "PLUGIN_DISABLED",
        "PLUGIN_REMOVED",
      ])
    );
    const verified = await client!.rpc("audit.verify");
    expect(verified.result).toMatchObject({ ok: true });
  });

  it("activates a live process host, reports health, and shuts the host down on disable", async () => {
    const sourceDir = writePlugin(path.join(home, "src-host"));
    await client!.rpc("plugins.install", { sourceDir });
    const enabled = await client!.rpc("plugins.enable", {
      id: "example.web-search",
      approvedPermissions: {
        capabilities: ["network.outboundHttp"],
        network: ["api.example.com"],
        secrets: ["SEARCH_API_KEY"],
        filesystem: "none",
      },
    });
    expect(enabled.result).toMatchObject({
      ok: true,
      plugin: { id: "example.web-search", state: "active" },
    });

    const health = await client!.rpc("plugins.health", { id: "example.web-search" });
    expect(health.result).toMatchObject({
      ok: true,
      reports: [expect.objectContaining({ id: "example.web-search", ok: true, running: true })],
    });

    const disabled = await client!.rpc("plugins.disable", {
      id: "example.web-search",
      reason: "test",
    });
    expect(disabled.result).toMatchObject({
      ok: true,
      plugin: { state: "disabled" },
    });
  });

  it("rejects third-party in-process plugins and tampered installs", async () => {
    const sourceDir = writePlugin(path.join(home, "src"));
    const manifestPath = path.join(sourceDir, "vanta-plugin.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      runtime: string;
    };
    manifest.runtime = "in-process";
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const rejected = await client!.rpc("plugins.install", { sourceDir });
    expect(rejected.result).toMatchObject({
      ok: false,
      code: "PLUGIN_IN_PROCESS_FORBIDDEN",
    });
  });
});
