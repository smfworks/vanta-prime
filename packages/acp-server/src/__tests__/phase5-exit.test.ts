import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { describe, expect, it } from "vitest";
import { createGateway, type GatewayHandle } from "@vanta-prime/gateway";
import { AuditLog } from "@vanta-prime/policy";
import type { LlmProvider } from "@vanta-prime/runtime";
import {
  WebSocketGatewayClient,
  createAcpServer,
  type AcpGatewayClient,
} from "../acp.js";

const TOKEN = "phase5-exit-gateway-token-012345";

const WORKFLOW = `apiVersion: vanta.workflows/v1
name: echo-pipeline
version: "1.0.0"
inputs:
  message:
    type: string
    required: true
capabilities: []
budget:
  profile: local
steps:
  - id: echo
    name: Echo message
    kind: echo
    inputs:
      text: "{{ inputs.message }}"
    outputSchema:
      type: object
      required: [text]
      properties:
        text:
          type: string
    gate:
      checks:
        - property: output.text
          equals: "{{ inputs.message }}"
outputs:
  schema:
    type: object
    required: [text]
    properties:
      text:
        type: string
  values:
    text: "{{ steps.echo.outputs.text }}"
`;

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

class TestClient {
  readonly events: Array<{ method?: string; params?: Record<string, unknown> }> = [];
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse & {
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.method === "event") this.events.push(msg);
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

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

function initRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "vcs@example.test"]);
  git(dir, ["config", "user.name", "Vanta Test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "primary\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "init"]);
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 4000,
  label = "condition"
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForApproval(client: TestClient): Promise<{ id: string }> {
  const started = Date.now();
  while (Date.now() - started < 5000) {
    const event = client.events.find((item) => item.params?.event === "approval.requested");
    const approval = event?.params?.approval as { id?: string } | undefined;
    if (approval?.id) return { id: approval.id };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for approval.requested");
}

function makeServer(gateway: AcpGatewayClient) {
  const lines: string[] = [];
  const server = createAcpServer({
    gateway,
    write: (line) => lines.push(line),
  });
  return {
    server,
    lines,
    parsed: () => lines.map((line) => JSON.parse(line) as JsonRpcMessage),
  };
}

function sessionUpdates(messages: JsonRpcMessage[], sessionId: string) {
  return messages.filter((message) => {
    if (message.method !== "session/update") return false;
    return (message.params as { sessionId?: string } | undefined)?.sessionId === sessionId;
  });
}

function updateKind(message: JsonRpcMessage): string | undefined {
  const update = message.params?.update as { sessionUpdate?: string } | undefined;
  return update?.sessionUpdate;
}

async function startGateway(options: {
  workspace: string;
  provider?: LlmProvider;
  approvalTimeoutMs?: number;
}): Promise<GatewayHandle> {
  return createGateway({
    workspaceRoot: options.workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    model: "mock-model",
    provider: options.provider,
    approvalTimeoutMs: options.approvalTimeoutMs ?? 4000,
    integrityCheckIntervalMs: 0,
  });
}

describe("Phase 5 exit criteria", () => {
  it("reruns a typed workflow with identical validated outputs, receipt hashes, passing gates, and a valid audit chain", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase5-wf-"));
    fs.writeFileSync(path.join(workspace, "echo.vanta.yaml"), WORKFLOW);
    const handle = await startGateway({ workspace });
    const client = await TestClient.connect(handle.port, TOKEN);
    try {
      const validated = await client.rpc("workflows.validate", {
        path: "echo.vanta.yaml",
        inputs: { message: "phase5-exit" },
      });
      expect(validated.error).toBeUndefined();
      expect((validated.result as { ok: boolean }).ok).toBe(true);

      const first = await client.rpc("workflows.run", {
        path: "echo.vanta.yaml",
        inputs: { message: "phase5-exit" },
      });
      const second = await client.rpc("workflows.run", {
        path: "echo.vanta.yaml",
        inputs: { message: "phase5-exit" },
      });
      expect(first.error).toBeUndefined();
      expect(second.error).toBeUndefined();
      const runA = first.result as {
        state: string;
        outputs: { text: string };
        inputHash: string;
        outputHash: string;
        steps: Array<{ verifyStatus?: string }>;
        receipt: { inputHash: string; outputHash: string; receiptHash: string };
      };
      const runB = second.result as typeof runA;
      expect(runA.state).toBe("completed");
      expect(runA.outputs).toEqual({ text: "phase5-exit" });
      expect(runA.outputs).toEqual(runB.outputs);
      expect(runA.inputHash).toBe(runB.inputHash);
      expect(runA.outputHash).toBe(runB.outputHash);
      expect(runA.receipt.inputHash).toBe(runB.receipt.inputHash);
      expect(runA.receipt.outputHash).toBe(runB.receipt.outputHash);
      expect(runA.receipt.receiptHash).toBe(runB.receipt.receiptHash);
      expect(runA.steps.every((step) => step.verifyStatus === "VERIFY_PASS")).toBe(true);
      expect(runB.steps.every((step) => step.verifyStatus === "VERIFY_PASS")).toBe(true);

      const audit = new AuditLog(path.join(workspace, "vanta.db"));
      expect(audit.verifyChain().ok).toBe(true);
      audit.close();
    } finally {
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("lets a simulated IDE approve a gated write, cancel an in-flight run, and restore a session over ACP", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase5-acp-"));
    let writeRound = 0;
    let hangStarted: (() => void) | undefined;
    const hangStartedPromise = new Promise<void>((resolve) => {
      hangStarted = resolve;
    });
    const handle = await startGateway({
      workspace,
      provider: {
        id: "mock",
        complete(req) {
          const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
          const prompt = lastUser?.content ?? "";
          if (prompt.includes("write the file")) {
            if (writeRound++ === 0) {
              return Promise.resolve({
                content: "",
                toolCalls: [
                  {
                    id: "tc-write",
                    name: "fs_write",
                    arguments: { path: "approved.txt", content: "approved-body\n" },
                  },
                ],
              });
            }
            req.onTextDelta?.("write complete");
            return Promise.resolve({ content: "write complete", toolCalls: [] });
          }
          if (prompt.includes("hang")) {
            hangStarted?.();
            req.onTextDelta?.("partial");
            return new Promise((_resolve, reject) => {
              const abort = (): void => {
                const err = new Error("aborted");
                err.name = "AbortError";
                reject(err);
              };
              if (req.signal?.aborted) {
                abort();
                return;
              }
              req.signal?.addEventListener("abort", abort, { once: true });
            });
          }
          const reply = `echo:${prompt}`;
          req.onTextDelta?.(reply);
          return Promise.resolve({ content: reply, toolCalls: [] });
        },
      },
    });
    const gateway = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${TOKEN}`
    );
    const first = makeServer(gateway);
    try {
      await gateway.request("settings.setCapability", {
        key: "filesystem.writeWorkspace",
        enabled: true,
        approval: "ask",
      });
      await first.server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (first.parsed()[0].result as { sessionId: string }).sessionId;

      const writePromise = first.server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: {
            sessionId,
            prompt: [{ type: "text", text: "write the file" }],
          },
        })
      );
      await waitFor(
        () => first.parsed().some((message) => message.method === "session/request_permission"),
        4000,
        "permission request"
      );
      const permission = first.parsed().find(
        (message) => message.method === "session/request_permission"
      )!;
      await first.server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permission.id,
          result: { outcome: { outcome: "selected", optionId: "allow_once" } },
        })
      );
      await writePromise;
      expect(fs.readFileSync(path.join(workspace, "approved.txt"), "utf8")).toBe(
        "approved-body\n"
      );
      expect(
        sessionUpdates(first.parsed(), sessionId).some(
          (message) => updateKind(message) === "agent_message_chunk"
        )
      ).toBe(true);

      const hangPromise = first.server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "session/prompt",
          params: { sessionId, prompt: [{ type: "text", text: "hang" }] },
        })
      );
      await hangStartedPromise;
      await waitFor(
        () =>
          sessionUpdates(first.parsed(), sessionId).some(
            (message) => updateKind(message) === "agent_message_chunk"
          ),
        3000,
        "streamed hang delta"
      );
      await first.server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/cancel",
          params: { sessionId },
        })
      );
      await Promise.race([
        hangPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("prompt did not settle after cancel")), 3000)
        ),
      ]);
      expect(first.parsed().find((message) => message.id === 3)?.result).toEqual({
        stopReason: "cancelled",
      });
    } finally {
      first.server.close();
      gateway.close();
    }

    const restored = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${TOKEN}`
    );
    const second = makeServer(restored);
    try {
      const sessionId = (first.parsed()[0].result as { sessionId: string }).sessionId;
      await second.server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "session/load",
          params: { sessionId, cwd: workspace, mcpServers: [] },
        })
      );
      expect(second.parsed().find((message) => message.id === 4)?.error).toBeUndefined();
      const replayText = sessionUpdates(second.parsed(), sessionId)
        .map((message) => {
          const update = message.params?.update as { content?: { text?: string } };
          return update.content?.text ?? "";
        })
        .join("\n");
      expect(replayText).toContain("write the file");
      const verify = (await restored.request("audit.verify")) as { ok: boolean };
      expect(verify.ok).toBe(true);
    } finally {
      second.server.close();
      restored.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("blocks remote push without capability, without approval, or after a changed diff, and succeeds only with both", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase5-vcs-"));
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase5-vcs-bare-"));
    initRepo(workspace);
    git(remote, ["init", "--bare", "-b", "main"]);
    git(workspace, ["remote", "add", "origin", remote]);
    const handle = await startGateway({ workspace, approvalTimeoutMs: 4000 });
    const client = await TestClient.connect(handle.port, TOKEN);
    try {
      await client.rpc("settings.setCapability", {
        key: "vcs.local",
        enabled: true,
        approval: "allow",
      });

      const created = await client.rpc("vcs.worktree.create", { runId: "run_exit" });
      expect(created.error).toBeUndefined();
      const record = created.result as { path: string };
      fs.writeFileSync(path.join(record.path, "ship.txt"), "payload\n");
      const committed = await client.rpc("vcs.worktree.commit", {
        runId: "run_exit",
        message: "ready to ship",
      });
      expect(committed.error).toBeUndefined();

      const noCapability = await client.rpc("vcs.remotePush", {
        runId: "run_exit",
        remote: "origin",
      });
      expect(noCapability.error?.message).toMatch(/blocked|denied|OFF|vcs.remotePush/i);
      expect(() => git(remote, ["rev-parse", "refs/heads/vanta/run-run_exit"])).toThrow();

      await client.rpc("settings.setCapability", {
        key: "vcs.remotePush",
        enabled: true,
        approval: "ask",
      });

      const deniedPending = client.rpc("vcs.remotePush", {
        runId: "run_exit",
        remote: "origin",
      });
      const deniedApproval = await waitForApproval(client);
      await client.rpc("approval.respond", { id: deniedApproval.id, approved: false });
      const denied = await deniedPending;
      expect(denied.error?.message).toMatch(/blocked|denied|approval/i);
      expect(() => git(remote, ["rev-parse", "refs/heads/vanta/run-run_exit"])).toThrow();

      client.events.length = 0;
      const changedPending = client.rpc("vcs.remotePush", {
        runId: "run_exit",
        remote: "origin",
      });
      const changedApproval = await waitForApproval(client);
      fs.writeFileSync(path.join(record.path, "tamper.txt"), "changed after preview\n");
      await client.rpc("vcs.worktree.commit", {
        runId: "run_exit",
        message: "tamper after approval preview",
      });
      await client.rpc("approval.respond", { id: changedApproval.id, approved: true });
      const changed = await changedPending;
      expect(changed.error?.message).toMatch(/preview|blocked/i);
      expect(() => git(remote, ["rev-parse", "refs/heads/vanta/run-run_exit"])).toThrow();

      client.events.length = 0;
      const allowedPending = client.rpc("vcs.remotePush", {
        runId: "run_exit",
        remote: "origin",
      });
      const allowedApproval = await waitForApproval(client);
      const requested = client.events.find((item) => item.params?.event === "approval.requested");
      const payload = requested?.params?.approval as {
        diffPreview?: string;
        argsSha256?: string;
      };
      expect(payload.diffPreview).toContain("unified diff");
      expect(payload.argsSha256).toMatch(/^[a-f0-9]{64}$/);
      await client.rpc("approval.respond", { id: allowedApproval.id, approved: true });
      const pushed = await allowedPending;
      expect(pushed.error).toBeUndefined();
      expect(git(remote, ["rev-parse", "refs/heads/vanta/run-run_exit"])).toMatch(
        /^[a-f0-9]{40,64}$/
      );

      const audit = new AuditLog(path.join(workspace, "vanta.db"));
      const codes = audit.listAll().map((event) => event.code);
      expect(codes).toContain("VCS_PUSH_BLOCKED");
      expect(codes).toContain("VCS_PUSH_APPROVED");
      expect(codes).toContain("VCS_PUSH_DONE");
      expect(audit.verifyChain().ok).toBe(true);
      audit.close();
    } finally {
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
      fs.rmSync(remote, { recursive: true, force: true });
    }
  });
});
