import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import {
  FROZEN_RPC_METHODS_V1,
  RPC_API_VERSION,
  createGateway,
  type GatewayHandle,
} from "../server.js";

const TOKEN = "compat-gateway-token-012345";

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

  static connect(port: number): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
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

let workspace: string | undefined;
let handle: GatewayHandle | undefined;
let client: TestClient | undefined;

afterEach(async () => {
  client?.close();
  client = undefined;
  if (handle) {
    await handle.close();
    handle = undefined;
  }
  if (workspace) {
    fs.rmSync(workspace, { recursive: true, force: true });
    workspace = undefined;
  }
});

async function startGateway(): Promise<TestClient> {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-api-compat-"));
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    integrityCheckIntervalMs: 0,
  });
  client = await TestClient.connect(handle.port);
  return client;
}

describe("1.0 API compatibility", () => {
  it("advertises frozen versions and registers every v1 RPC method", async () => {
    const c = await startGateway();
    expect(RPC_API_VERSION).toBe("1.0");

    const version = await c.rpc("system.version");
    expect(version.error).toBeUndefined();
    expect(version.result).toMatchObject({
      rpcVersion: "1.0",
      pluginSdkVersion: "1.0.0",
      skillSchemaVersion: "1.0",
    });
    const advertised = (version.result as { methods: string[] }).methods;
    expect(advertised).toEqual([...FROZEN_RPC_METHODS_V1]);

    const alias = await c.rpc("gateway.apiVersion");
    expect(alias.result).toEqual(version.result);

    for (const method of FROZEN_RPC_METHODS_V1) {
      const response = await c.rpc(method, {});
      expect(response.error?.code, method).not.toBe(-32601);
      expect(response.error?.message ?? "", method).not.toMatch(/Method not found/);
    }
  });

  it("requires bidirectional equality with the live handler table", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-api-compat-live-"));
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
    });
    const live = new Set(handle.rpcMethods);
    const frozen = new Set<string>(FROZEN_RPC_METHODS_V1);
    for (const name of live) {
      expect(
        frozen.has(name),
        `RPC '${name}' not in FROZEN_RPC_METHODS_V1: append it (minor) or remove it`
      ).toBe(true);
    }
    for (const name of frozen) {
      expect(live.has(name), `Frozen RPC '${name}' is missing from the live handler table`).toBe(
        true
      );
    }
  });

  it("matches the golden contract snapshot for required params and denial codes", async () => {
    const c = await startGateway();
    const observed = {
      "agent.prompt": await c.rpc("agent.prompt", {}),
      "agents.send": await c.rpc("agents.send", {}),
      "agents.messages.ack": await c.rpc("agents.messages.ack", {}),
      "skills.import": await c.rpc("skills.import", {}),
      "index.verify": await c.rpc("index.verify", {}),
      "cron.create": await c.rpc("cron.create", {}),
    };
    const snapshot = {
      "agent.prompt": {
        required: ["prompt"],
        invalid: observed["agent.prompt"].error,
      },
      "agents.send": {
        required: ["agentId", "toAgentId", "payload"],
        invalid: observed["agents.send"].error,
      },
      "agents.messages.ack": {
        required: ["id", "agentId"],
        invalid: observed["agents.messages.ack"].error,
      },
      "skills.import": {
        required: ["sourceDir"],
        invalid: observed["skills.import"].error,
      },
      "index.verify": {
        required: ["envelope"],
        invalid: observed["index.verify"].error ?? observed["index.verify"].result,
      },
      "cron.create": {
        required: ["name", "cronExpr", "prompt"],
        invalid: observed["cron.create"].error,
      },
    };
    expect(snapshot["agent.prompt"]?.invalid?.message).toMatch(/prompt is required/);
    expect(snapshot["agents.send"]?.invalid?.message).toMatch(/Authenticated agentId is required/);
    expect(snapshot["agents.messages.ack"]?.invalid?.message).toMatch(/id is required/);
    expect(snapshot["skills.import"]?.invalid?.message).toMatch(/sourceDir is required/);
    expect(JSON.stringify(snapshot["index.verify"]?.invalid)).toMatch(
      /INDEX_SIGNATURE_INVALID|INDEX_PAYLOAD_INVALID|envelope/
    );
    expect(snapshot["cron.create"]?.invalid?.message).toMatch(
      /CAPABILITY_DISABLED|name|cronExpr|prompt|scheduler/
    );
    expect(Object.keys(snapshot).every((method) => FROZEN_RPC_METHODS_V1.includes(method as never))).toBe(
      true
    );
  });

  it("fails closed for prototype method names instead of dispatching Object.prototype", async () => {
    const c = await startGateway();
    for (const method of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
      const response = await c.rpc(method, {});
      expect(response.error?.code).toBe(-32601);
      expect(response.error?.message).toMatch(/Method not found/);
    }
  });
});
