import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import {
  AuditLog,
  CAPABILITY_KEYS,
  CAPABILITY_META,
  PolicyEngine,
  SettingsStore,
  applySettingsPatch,
  effectiveMode,
  enabledCapabilityCount,
  verifyRegulatoryOutput,
  type ApprovalMode,
  type CapabilityKey,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";

export const GATEWAY_VERSION = "0.1.0";

export interface GatewayOptions {
  workspaceRoot: string;
  token: string;
  host?: string;
  port?: number;
}

export interface GatewayHandle {
  wss: WebSocketServer;
  host: string;
  port: number;
  policy: PolicyEngine;
  getSettings(): VantaSecuritySettings;
  close(): Promise<void>;
}

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

interface RpcError {
  code: number;
  message: string;
}

const VALID_BACKENDS = new Set(["local", "docker", "ssh"]);

function tokenMatches(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function extractToken(req: { headers?: Record<string, unknown>; url?: string }): string | undefined {
  const header = req.headers?.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    return header.slice("Bearer ".length).trim();
  }
  if (typeof req.url === "string") {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const queryToken = url.searchParams.get("token");
      if (queryToken) return queryToken;
    } catch {
      // ignore malformed URL
    }
  }
  return undefined;
}

function isCapabilityKey(value: unknown): value is CapabilityKey {
  return (
    typeof value === "string" &&
    (CAPABILITY_KEYS as readonly string[]).includes(value)
  );
}

function isApprovalMode(value: unknown): value is ApprovalMode {
  return value === "ask" || value === "allow";
}

export async function createGateway(
  options: GatewayOptions
): Promise<GatewayHandle> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 4110;
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const token = options.token;

  if (!token || token.length < 16) {
    throw new Error("Gateway token must be at least 16 characters.");
  }

  fs.mkdirSync(workspaceRoot, { recursive: true });

  const store = new SettingsStore(workspaceRoot);
  let settings = store.loadSync();
  const audit = new AuditLog(path.join(workspaceRoot, "vanta.db"));
  const policy = new PolicyEngine(settings, { audit });
  const clients = new Set<WebSocket>();

  const wss = new WebSocketServer({ host, port });

  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", (err) => reject(err));
  });

  const address = wss.address();
  const actualPort =
    typeof address === "object" && address !== null ? address.port : port;

  function send(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ jsonrpc: "2.0", ...payload }));
    }
  }

  function sendResult(ws: WebSocket, id: string | number | null | undefined, result: unknown): void {
    if (id === undefined) return;
    send(ws, { id, result });
  }

  function sendError(
    ws: WebSocket,
    id: string | number | null | undefined,
    code: number,
    message: string
  ): void {
    send(ws, { id: id ?? null, error: { code, message } });
  }

  function broadcast(event: string, params: Record<string, unknown>): void {
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      method: "event",
      params: { event, ...params },
    });
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  }

  function persistSettings(next: VantaSecuritySettings): void {
    settings = next;
    policy.updateSettings(next);
    store.saveSync(next);
  }

  type Handler = (
    ws: WebSocket,
    id: string | number | null | undefined,
    params: Record<string, unknown>
  ) => Promise<void> | void;

  const handlers: Record<string, Handler> = {
    ping(_ws, id) {
      sendResult(_ws, id, { pong: true, timestamp: new Date().toISOString() });
    },

    "system.status"(ws, id) {
      sendResult(ws, id, {
        name: "Vanta Prime Gateway",
        version: GATEWAY_VERSION,
        workspaceRoot,
        posture:
          enabledCapabilityCount(settings) === 0 ? "default-off" : "custom",
        enabledCapabilities: enabledCapabilityCount(settings),
        regulatoryMode: settings.regulatory.enabled,
        validatedSources: settings.regulatory.validatedSources.length,
      });
    },

    "settings.get"(ws, id) {
      sendResult(ws, id, settings);
    },

    "settings.setCapability"(ws, id, params) {
      const key = params.key;
      if (!isCapabilityKey(key)) {
        sendError(ws, id, -32602, "Invalid capability key.");
        return;
      }
      const patch: { enabled?: boolean; approval?: ApprovalMode } = {};
      if (typeof params.enabled === "boolean") patch.enabled = params.enabled;
      if (params.approval !== undefined) {
        if (!isApprovalMode(params.approval)) {
          sendError(ws, id, -32602, "approval must be 'ask' or 'allow'.");
          return;
        }
        patch.approval = params.approval;
      }
      if (Object.keys(patch).length === 0) {
        sendError(ws, id, -32602, "Provide enabled and/or approval.");
        return;
      }

      const next = applySettingsPatch(
        settings,
        { capabilities: { [key]: patch } },
        workspaceRoot
      );
      persistSettings(next);
      broadcast("settingsChanged", { settings });
      sendResult(ws, id, {
        key,
        state: next.capabilities[key],
        effectiveMode: effectiveMode(next, key),
        meta: CAPABILITY_META[key],
        settings: next,
      });
    },

    "settings.update"(ws, id, params) {
      const patch: Record<string, unknown> = {};
      if ("capabilities" in params) patch.capabilities = params.capabilities;
      if ("regulatory" in params) patch.regulatory = params.regulatory;
      if ("network" in params) patch.network = params.network;
      if ("blockedPathPatterns" in params) {
        patch.blockedPathPatterns = params.blockedPathPatterns;
      }
      if (Object.keys(patch).length === 0) {
        sendError(ws, id, -32602, "No updatable settings field provided.");
        return;
      }
      try {
        const next = applySettingsPatch(
          settings,
          patch as Parameters<typeof applySettingsPatch>[1],
          workspaceRoot
        );
        persistSettings(next);
        broadcast("settingsChanged", { settings });
        sendResult(ws, id, next);
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "Invalid settings patch."
        );
      }
    },

    async "policy.testToolCall"(ws, id, params) {
      const toolName = typeof params.toolName === "string" ? params.toolName : "";
      if (!toolName) {
        sendError(ws, id, -32602, "toolName is required.");
        return;
      }
      const requiredCapability = params.requiredCapability;
      if (requiredCapability !== undefined && !isCapabilityKey(requiredCapability)) {
        sendError(ws, id, -32602, "Unknown requiredCapability.");
        return;
      }
      const backend =
        typeof params.backend === "string" && VALID_BACKENDS.has(params.backend)
          ? (params.backend as "local" | "docker" | "ssh")
          : "local";

      const args =
        params.args && typeof params.args === "object" && !Array.isArray(params.args)
          ? (params.args as Record<string, unknown>)
          : {};

      const verdict = await policy.evaluate({
        agentId: typeof params.agentId === "string" ? params.agentId : "primary",
        sessionId:
          typeof params.sessionId === "string" ? params.sessionId : "default",
        toolName,
        requiredCapability,
        args,
        backend,
        regulatoryMode:
          typeof params.regulatoryMode === "boolean"
            ? params.regulatoryMode
            : settings.regulatory.enabled,
      });
      sendResult(ws, id, verdict);
    },

    "regulatory.verify"(ws, id, params) {
      const draft = typeof params.draft === "string" ? params.draft : "";
      const result = verifyRegulatoryOutput(
        draft,
        settings.regulatory.validatedSources,
        settings.regulatory.failClosedOnNoSources
      );
      sendResult(ws, id, result);
    },

    "audit.tail"(ws, id, params) {
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : 50;
      sendResult(ws, id, { events: audit.tail(limit) });
    },

    "audit.verify"(ws, id) {
      sendResult(ws, id, audit.verifyChain());
    },
  };

  wss.on("connection", (ws, req) => {
    const provided = extractToken({ headers: req.headers as Record<string, unknown>, url: req.url });
    if (!tokenMatches(provided, token)) {
      ws.close(4001, "Unauthorized");
      return;
    }

    clients.add(ws);

    ws.on("close", () => {
      clients.delete(ws);
    });

    ws.on("message", (raw) => {
      let request: RpcRequest;
      try {
        request = JSON.parse(raw.toString()) as RpcRequest;
      } catch {
        sendError(ws, null, -32700, "Parse error: invalid JSON.");
        return;
      }

      if (!request || typeof request !== "object" || typeof request.method !== "string") {
        sendError(ws, request?.id ?? null, -32600, "Invalid Request.");
        return;
      }

      const params =
        request.params && typeof request.params === "object"
          ? (request.params as Record<string, unknown>)
          : {};

      const handler = handlers[request.method];
      if (!handler) {
        sendError(ws, request.id, -32601, `Method not found: ${request.method}`);
        return;
      }

      Promise.resolve()
        .then(() => handler(ws, request.id, params))
        .catch((err: unknown) => {
          const message =
            err instanceof Error ? err.message : "Internal gateway error";
          sendError(ws, request.id, -32603, message);
        });
    });

    ws.on("error", (err) => {
      console.error("[Vanta Prime] WebSocket error:", err.message);
    });

    send(ws, {
      method: "event",
      params: {
        event: "ready",
        version: GATEWAY_VERSION,
        posture:
          enabledCapabilityCount(settings) === 0 ? "default-off" : "custom",
      },
    });
  });

  const close = async (): Promise<void> => {
    for (const client of clients) {
      try {
        client.close(1001, "Gateway shutting down");
      } catch {
        // ignore
      }
    }
    clients.clear();
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
    policy.close();
  };

  return {
    wss,
    host,
    port: actualPort,
    policy,
    getSettings: () => settings,
    close,
  };
}
