import { enableCapability } from "./operatorClient.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createGateway, type GatewayHandle } from "@vanta-prime/gateway";
import type { LlmProvider } from "@vanta-prime/runtime";
import {
  WebSocketGatewayClient,
  createAcpServer,
  type AcpGatewayClient,
} from "../acp.js";

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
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

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
  label = "condition"
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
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
  token: string;
  provider: LlmProvider;
  approvalTimeoutMs?: number;
}): Promise<GatewayHandle> {
  return createGateway({
    workspaceRoot: options.workspace,
    token: options.token,
    host: "127.0.0.1",
    port: 0,
    model: "mock-model",
    provider: options.provider,
    approvalTimeoutMs: options.approvalTimeoutMs ?? 4000,
    integrityCheckIntervalMs: 0,
  });
}

describe("ACP Slice 5.3 streaming, permissions, cancel, and load", () => {
  it("streams incremental session/update chunks before the prompt result", async () => {
    const handlers = new Set<
      (event: string, params: Record<string, unknown>) => void
    >();
    let resolvePrompt: ((value: unknown) => void) | undefined;
    const gateway: AcpGatewayClient = {
      request: vi.fn(async (method: string) => {
        if (method === "agent.prompt") {
          return new Promise((resolve) => {
            resolvePrompt = resolve;
          });
        }
        return {};
      }),
      close: vi.fn(),
      onEvent(handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    };
    const { server, parsed } = makeServer(gateway);
    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
    );
    const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
    const promptPromise = server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: { sessionId, prompt: [{ type: "text", text: "stream please" }] },
      })
    );

    await waitFor(() => Boolean(resolvePrompt), 1000, "prompt start");
    for (const handler of handlers) {
      handler("agent.delta", { sessionId, delta: "Hello" });
      handler("agent.delta", { sessionId, delta: " world" });
      handler("agent.tool", {
        sessionId,
        phase: "start",
        toolCallId: "tc-1",
        toolName: "fs_read",
        args: { path: "note.txt" },
      });
      handler("agent.tool", {
        sessionId,
        phase: "progress",
        toolCallId: "tc-1",
        toolName: "fs_read",
      });
      handler("agent.verdict", {
        sessionId,
        toolName: "fs_read",
        status: "pass",
        proposalId: "prop-1",
        reasons: [],
        evidenceSha256: "abc",
      });
      handler("agent.tool", {
        sessionId,
        phase: "result",
        toolCallId: "tc-1",
        toolName: "fs_read",
        result: "note",
      });
    }
    resolvePrompt?.({ output: "Hello world", stopReason: "end_turn" });
    await promptPromise;

    const out = parsed();
    const updates = sessionUpdates(out, sessionId);
    const kinds = updates.map(updateKind);
    expect(kinds.filter((kind) => kind === "agent_message_chunk").length).toBeGreaterThanOrEqual(2);
    expect(kinds).toContain("tool_call");
    expect(kinds).toContain("tool_call_update");
    const firstChunk = updates.findIndex(
      (message) => updateKind(message) === "agent_message_chunk"
    );
    const resultIndex = out.findIndex((message) => message.id === 2);
    expect(firstChunk).toBeGreaterThanOrEqual(0);
    expect(firstChunk).toBeLessThan(resultIndex);
    const texts = updates
      .filter((message) => updateKind(message) === "agent_message_chunk")
      .map((message) => {
        const update = message.params?.update as {
          content?: { text?: string };
        };
        return update.content?.text ?? "";
      });
    expect(texts.join("")).toContain("Hello world");
    expect(out.find((message) => message.id === 2)?.result).toEqual({
      stopReason: "end_turn",
    });
  });

  it("bridges a gated file write through session/request_permission and executes after approval", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-perm-ok-"));
    const token = "acp-perm-ok-token-0123456789";
    let round = 0;
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        async complete(req) {
          if (round++ === 0) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "tc-write",
                  name: "fs_write",
                  arguments: { path: "approved.txt", content: "approved-body\n" },
                },
              ],
            };
          }
          req.onTextDelta?.("write complete");
          return { content: "write complete", toolCalls: [] };
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      await enableCapability(handle.port, token, {
        key: "filesystem.writeWorkspace",
        enabled: true,
        approval: "ask",
      });
      await server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
      const promptPromise = server.handleLine(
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
        () => parsed().some((message) => message.method === "session/request_permission"),
        3000,
        "permission request"
      );
      const permission = parsed().find(
        (message) => message.method === "session/request_permission"
      )!;
      const params = permission.params as {
        sessionId: string;
        toolCall: {
          title?: string;
          rawInput?: Record<string, unknown>;
          content?: Array<{ content?: { text?: string } }>;
        };
        options: Array<{ optionId: string; kind: string }>;
      };
      expect(params.sessionId).toBe(sessionId);
      expect(JSON.stringify(params)).toContain("fs_write");
      expect(JSON.stringify(params)).toMatch(/diff|approved-body|\+\+\+/i);
      expect(JSON.stringify(params)).toMatch(/apr_|argsSha256|[a-f0-9]{64}/);
      expect(params.options.some((option) => option.kind === "allow_once")).toBe(true);

      await server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permission.id,
          result: { outcome: { outcome: "selected", optionId: "allow_once" } },
        })
      );
      await promptPromise;

      expect(fs.readFileSync(path.join(workspace, "approved.txt"), "utf8")).toBe(
        "approved-body\n"
      );
      const updates = sessionUpdates(parsed(), sessionId);
      expect(updates.some((message) => updateKind(message) === "tool_call")).toBe(true);
      expect(
        updates.some((message) => {
          const update = message.params?.update as {
            sessionUpdate?: string;
            status?: string;
            title?: string;
          };
          return (
            update.sessionUpdate === "tool_call_update" &&
            (update.status === "completed" ||
              String(update.title ?? "").toLowerCase().includes("verif"))
          );
        })
      ).toBe(true);
      expect(parsed().find((message) => message.id === 2)?.result).toEqual({
        stopReason: "end_turn",
      });
      const verify = (await client.request("audit.verify")) as { ok: boolean };
      expect(verify.ok).toBe(true);
    } finally {
      server.close();
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("denies a gated file write with zero filesystem mutation when the IDE rejects permission", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-perm-no-"));
    const token = "acp-perm-no-token-0123456789";
    let round = 0;
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        async complete() {
          if (round++ === 0) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "tc-write-deny",
                  name: "fs_write",
                  arguments: { path: "denied.txt", content: "should-not-exist\n" },
                },
              ],
            };
          }
          return { content: "write denied", toolCalls: [] };
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      await enableCapability(handle.port, token, {
        key: "filesystem.writeWorkspace",
        enabled: true,
        approval: "ask",
      });
      await server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
      const promptPromise = server.handleLine(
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
        () => parsed().some((message) => message.method === "session/request_permission"),
        3000,
        "permission request"
      );
      const permission = parsed().find(
        (message) => message.method === "session/request_permission"
      )!;
      await server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: permission.id,
          result: { outcome: { outcome: "selected", optionId: "reject" } },
        })
      );
      await promptPromise;
      expect(fs.existsSync(path.join(workspace, "denied.txt"))).toBe(false);
      const pending = (await client.request("approval.list")) as {
        approvals: unknown[];
      };
      expect(pending.approvals).toEqual([]);
      const verify = (await client.request("audit.verify")) as { ok: boolean };
      expect(verify.ok).toBe(true);
    } finally {
      server.close();
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("cancels an in-flight streamed turn with a cancelled stop reason", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-cancel-stream-"));
    const token = "acp-cancel-stream-token-012345";
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        complete(req) {
          started?.();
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
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      await server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
      const promptPromise = server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: { sessionId, prompt: [{ type: "text", text: "hang" }] },
        })
      );
      await startedPromise;
      await waitFor(
        () =>
          sessionUpdates(parsed(), sessionId).some(
            (message) => updateKind(message) === "agent_message_chunk"
          ),
        2000,
        "streamed delta"
      );
      await server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/cancel",
          params: { sessionId },
        })
      );
      await Promise.race([
        promptPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("prompt did not settle after cancel")), 2000)
        ),
      ]);
      expect(parsed().find((message) => message.id === 2)?.result).toEqual({
        stopReason: "cancelled",
      });
      const cancelUpdate = sessionUpdates(parsed(), sessionId).find((message) => {
        const update = message.params?.update as { status?: string; content?: { text?: string } };
        return (
          update.status === "cancelled" ||
          String(update.content?.text ?? "").toLowerCase().includes("cancel")
        );
      });
      expect(cancelUpdate).toBeTruthy();
      const pending = (await client.request("approval.list")) as { approvals: unknown[] };
      expect(pending.approvals).toEqual([]);
      const verify = (await client.request("audit.verify")) as { ok: boolean };
      expect(verify.ok).toBe(true);
    } finally {
      server.close();
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("cancels while waiting on session/request_permission and leaves no pending approvals", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-cancel-perm-"));
    const token = "acp-cancel-perm-token-01234567";
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        async complete() {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-cancel-write",
                name: "fs_write",
                arguments: { path: "cancelled.txt", content: "nope\n" },
              },
            ],
          };
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      await enableCapability(handle.port, token, {
        key: "filesystem.writeWorkspace",
        enabled: true,
        approval: "ask",
      });
      await server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
      const promptPromise = server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: { sessionId, prompt: [{ type: "text", text: "write" }] },
        })
      );
      await waitFor(
        () => parsed().some((message) => message.method === "session/request_permission"),
        3000,
        "permission request"
      );
      await server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/cancel",
          params: { sessionId },
        })
      );
      await Promise.race([
        promptPromise,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("permission wait did not settle after cancel")),
            2000
          )
        ),
      ]);
      expect(parsed().find((message) => message.id === 2)?.result).toEqual({
        stopReason: "cancelled",
      });
      expect(fs.existsSync(path.join(workspace, "cancelled.txt"))).toBe(false);
      const pending = (await client.request("approval.list")) as { approvals: unknown[] };
      expect(pending.approvals).toEqual([]);
      const verify = (await client.request("audit.verify")) as { ok: boolean };
      expect(verify.ok).toBe(true);
    } finally {
      server.close();
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("auto-denies a pending permission request when the IDE disconnects", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-disco-"));
    const token = "acp-disco-token-0123456789ab";
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        async complete() {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-disco",
                name: "fs_write",
                arguments: { path: "disco.txt", content: "nope\n" },
              },
            ],
          };
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      await enableCapability(handle.port, token, {
        key: "filesystem.writeWorkspace",
        enabled: true,
        approval: "ask",
      });
      await server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
      const promptPromise = server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: { sessionId, prompt: [{ type: "text", text: "write" }] },
        })
      );
      await waitFor(
        () => parsed().some((message) => message.method === "session/request_permission"),
        3000,
        "permission request"
      );
      server.close();
      await Promise.race([
        promptPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("disconnect did not settle prompt")), 2000)
        ),
      ]);
      expect(fs.existsSync(path.join(workspace, "disco.txt"))).toBe(false);
      const pending = (await client.request("approval.list")) as { approvals: unknown[] };
      expect(pending.approvals).toEqual([]);
    } finally {
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("loads a persisted session across a new ACP connection and continues with history", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-load-"));
    const token = "acp-load-token-0123456789abcd";
    const seen: string[] = [];
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        async complete(req) {
          const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
          seen.push(req.messages.map((message) => message.content).join("\n"));
          const reply = `echo:${lastUser?.content ?? ""}`;
          req.onTextDelta?.(reply);
          return { content: reply, toolCalls: [] };
        },
      },
    });
    const client1 = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const first = makeServer(client1);
    let sessionId = "";
    try {
      await first.server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      sessionId = (first.parsed()[0].result as { sessionId: string }).sessionId;
      await first.server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: {
            sessionId,
            prompt: [{ type: "text", text: "Remember codename ORBIT." }],
          },
        })
      );
    } finally {
      first.server.close();
      client1.close();
    }

    const client2 = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const second = makeServer(client2);
    try {
      await second.server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "session/load",
          params: { sessionId, cwd: workspace, mcpServers: [] },
        })
      );
      const loaded = second.parsed();
      expect(loaded.find((message) => message.id === 3)?.error).toBeUndefined();
      expect(loaded.find((message) => message.id === 3)?.result).toEqual({});
      const replay = sessionUpdates(loaded, sessionId);
      const replayText = replay
        .map((message) => {
          const update = message.params?.update as { content?: { text?: string } };
          return update.content?.text ?? "";
        })
        .join("\n");
      expect(replayText).toContain("Remember codename ORBIT.");
      expect(replayText).toContain("echo:Remember codename ORBIT.");
      const loadResultIndex = loaded.findIndex((message) => message.id === 3);
      const lastReplayIndex = loaded.reduce(
        (last, message, index) => (message.method === "session/update" ? index : last),
        -1
      );
      expect(lastReplayIndex).toBeGreaterThanOrEqual(0);
      expect(lastReplayIndex).toBeLessThan(loadResultIndex);

      await second.server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "session/prompt",
          params: {
            sessionId,
            prompt: [{ type: "text", text: "What codename did I give you?" }],
          },
        })
      );
      expect(seen.at(-1)).toContain("ORBIT");
      expect(second.parsed().find((message) => message.id === 4)?.result).toEqual({
        stopReason: "end_turn",
      });
    } finally {
      second.server.close();
      client2.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("returns a JSON-RPC error when session/load is given an unknown session id", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-load-miss-"));
    const token = "acp-load-miss-token-012345678";
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        async complete() {
          return { content: "unused", toolCalls: [] };
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      await server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "session/load",
          params: { sessionId: "vp_sess_missing", cwd: workspace, mcpServers: [] },
        })
      );
      expect(parsed()[0]).toMatchObject({
        id: 9,
        error: { code: -32602 },
      });
    } finally {
      server.close();
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("handles permission responses over the stdio transport while a prompt is in flight", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-stdio-"));
    const token = "acp-stdio-token-0123456789abc";
    let round = 0;
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        async complete() {
          if (round++ === 0) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "tc-stdio",
                  name: "fs_write",
                  arguments: { path: "stdio.txt", content: "stdio-ok\n" },
                },
              ],
            };
          }
          return { content: "stdio write complete", toolCalls: [] };
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    let buffer = "";
    output.on("data", (chunk: Buffer | string) => {
      buffer += chunk.toString();
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        if (part.trim()) lines.push(part);
      }
    });
    const server = createAcpServer({
      gateway: client,
      write: (line) => output.write(`${line}\n`),
    });
    const attached = server.attachStream(input);
    const parsed = () => lines.map((line) => JSON.parse(line) as JsonRpcMessage);
    try {
      await enableCapability(handle.port, token, {
        key: "filesystem.writeWorkspace",
        enabled: true,
        approval: "ask",
      });
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })}\n`
      );
      await waitFor(() => parsed().some((message) => message.id === 1), 2000, "session/new");
      const sessionId = (parsed().find((message) => message.id === 1)?.result as {
        sessionId: string;
      }).sessionId;
      input.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: { sessionId, prompt: [{ type: "text", text: "write" }] },
        })}\n`
      );
      await waitFor(
        () => parsed().some((message) => message.method === "session/request_permission"),
        3000,
        "stdio permission request"
      );
      const permission = parsed().find(
        (message) => message.method === "session/request_permission"
      )!;
      input.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: permission.id,
          result: { outcome: { outcome: "selected", optionId: "approve" } },
        })}\n`
      );
      await waitFor(
        () => parsed().some((message) => message.id === 2),
        3000,
        "stdio prompt result"
      );
      expect(fs.readFileSync(path.join(workspace, "stdio.txt"), "utf8")).toBe("stdio-ok\n");
      expect(parsed().find((message) => message.id === 2)?.result).toEqual({
        stopReason: "end_turn",
      });
    } finally {
      attached.close();
      server.close();
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("keeps a gated write blocked under Integrity Lockdown even if the IDE approves", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-lock-"));
    const token = "acp-lock-token-0123456789abcd";
    const handle = await startGateway({
      workspace,
      token,
      provider: {
        id: "mock",
        async complete() {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-lock",
                name: "fs_write",
                arguments: { path: "locked.txt", content: "nope\n" },
              },
            ],
          };
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      await enableCapability(handle.port, token, {
        key: "filesystem.writeWorkspace",
        enabled: true,
        approval: "ask",
      });
      execFileSync(
        "python3",
        [
          "-c",
          "import sqlite3,sys; con=sqlite3.connect(sys.argv[1]); con.execute(sys.argv[2]); con.commit(); con.close()",
          path.join(workspace, "vanta.db"),
          "UPDATE audit_events SET reason = 'tampered' WHERE id = 1",
        ],
        { stdio: "pipe" }
      );
      await client.request("integrity.check");

      await server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
      await server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: { sessionId, prompt: [{ type: "text", text: "write" }] },
        })
      );
      expect(fs.existsSync(path.join(workspace, "locked.txt"))).toBe(false);
      const promptResult = parsed().find((message) => message.id === 2);
      expect(promptResult?.error?.message).toContain("INTEGRITY_LOCKDOWN");
      expect(parsed().some((message) => message.method === "session/request_permission")).toBe(
        false
      );
    } finally {
      server.close();
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
