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
  type ValidatedSource,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { ValidatedSourceRegistry } from "@vanta-prime/sources";
import { SkillRegistry } from "@vanta-prime/skills";
import { MemoryStore } from "@vanta-prime/memory";
import {
  AgentRuntime,
  OpenAiCompatibleProvider,
  type LlmProvider,
} from "@vanta-prime/runtime";
import { CronScheduler } from "@vanta-prime/scheduler";

export const GATEWAY_VERSION = "0.1.0";

export interface GatewayOptions {
  workspaceRoot: string;
  token: string;
  host?: string;
  port?: number;
  /** Injectable model provider (tests); defaults to an OpenAI-compatible endpoint. */
  provider?: LlmProvider;
  model?: string;
  llmBaseUrl?: string;
  llmApiKey?: string;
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

  const registry = new ValidatedSourceRegistry(
    path.join(workspaceRoot, "sources.db")
  );
  const skills = new SkillRegistry(workspaceRoot, policy);
  await skills.reloadIndex();
  const memory = new MemoryStore(workspaceRoot, policy, {
    dbPath: path.join(workspaceRoot, "vanta.db"),
  });
  const provider =
    options.provider ??
    new OpenAiCompatibleProvider({
      baseUrl:
        options.llmBaseUrl ??
        process.env.VANTA_LLM_BASE_URL ??
        "http://127.0.0.1:11434/v1",
      apiKey: options.llmApiKey ?? process.env.VANTA_LLM_API_KEY,
    });
  const runtime = new AgentRuntime({
    workspaceRoot,
    model: options.model ?? process.env.VANTA_LLM_MODEL ?? "llama3.3",
    provider,
    policy,
    skills,
    memory,
    registry,
  });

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

  const scheduler = new CronScheduler(
    workspaceRoot,
    policy,
    async (job) => {
      const jobSettings: VantaSecuritySettings = {
        ...settings,
        regulatory: { ...settings.regulatory, enabled: job.regulatoryMode },
      };
      const result = await runtime.runTurn({
        sessionId: `cron_${job.id}`,
        agentId: "scheduler",
        userPrompt: job.prompt,
        settings: jobSettings,
      });
      return result.output;
    },
    async (channel, message, recipient) => {
      if (channel === "web" || channel === "ui" || channel === "console") {
        broadcast("cron.delivery", {
          channel,
          recipient: recipient ?? null,
          message,
          deliveredAt: new Date().toISOString(),
        });
      } else {
        console.log(
          `[Vanta Prime] Channel delivery to ${channel}${recipient ? `:${recipient}` : ""}`
        );
      }
    },
    { dbPath: path.join(workspaceRoot, "vanta.db") }
  );
  scheduler.startAll();

  function nextSourceId(): string {
    let max = 100;
    for (const source of registry.listSources()) {
      const match = /^SRC-(\d+)$/.exec(source.id);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `SRC-${String(max + 1).padStart(3, "0")}`;
  }

  function registryValidatedSources(): ValidatedSource[] {
    return registry.listSources().map((s) => ({
      id: s.id,
      title: s.title,
      uri: s.uri,
      sha256: s.sha256,
      approvedBy: s.approvedBy,
      approvedAt: s.approvedAt,
    }));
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

    "policy.capabilities"(ws, id) {
      sendResult(
        ws,
        id,
        CAPABILITY_KEYS.map((key) => ({
          key,
          ...CAPABILITY_META[key],
        }))
      );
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
      const registrySources = registryValidatedSources();
      const sources =
        registrySources.length > 0
          ? registrySources
          : settings.regulatory.validatedSources;
      const result = verifyRegulatoryOutput(
        draft,
        sources,
        settings.regulatory.failClosedOnNoSources && sources.length === 0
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

    async "agent.prompt"(ws, id, params) {
      const prompt = typeof params.prompt === "string" ? params.prompt : "";
      if (!prompt.trim()) {
        sendError(ws, id, -32602, "prompt is required.");
        return;
      }
      const sessionId =
        typeof params.sessionId === "string" && params.sessionId.length > 0
          ? params.sessionId
          : "web";
      const result = await runtime.runTurn({
        sessionId,
        agentId: typeof params.agentId === "string" ? params.agentId : "primary",
        userPrompt: prompt,
        settings,
      });
      sendResult(ws, id, result);
    },

    "skills.list"(ws, id) {
      sendResult(
        ws,
        id,
        skills.listSummaries().map((s) => ({
          name: s.name,
          description: s.description,
          compatibility: s.compatibility,
          allowedTools: s.allowedTools,
        }))
      );
    },

    "sources.list"(ws, id) {
      sendResult(ws, id, { sources: registry.listSources() });
    },

    "sources.ingest"(ws, id, params) {
      const title = typeof params.title === "string" ? params.title.trim() : "";
      const text = typeof params.text === "string" ? params.text : "";
      if (!title || !text.trim()) {
        sendError(ws, id, -32602, "title and text are required.");
        return;
      }
      const sourceId =
        typeof params.id === "string" && params.id.trim().length > 0
          ? params.id.trim()
          : nextSourceId();
      const uri =
        typeof params.uri === "string" && params.uri.trim().length > 0
          ? params.uri.trim()
          : `vanta://sources/${sourceId}`;
      const approvedBy =
        typeof params.approvedBy === "string" && params.approvedBy.trim().length > 0
          ? params.approvedBy.trim()
          : "operator";
      try {
        const result = registry.ingestText({
          id: sourceId,
          title,
          text,
          uri,
          version:
            typeof params.version === "string" ? params.version : undefined,
          effectiveDate:
            typeof params.effectiveDate === "string"
              ? params.effectiveDate
              : undefined,
          approvedBy,
          approvedAt:
            typeof params.approvedAt === "string" ? params.approvedAt : undefined,
        });
        broadcast("sourcesChanged", { sources: registry.listSources() });
        sendResult(ws, id, {
          source: result.source,
          chunkCount: result.chunkCount,
          sources: registry.listSources(),
        });
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "Invalid source payload."
        );
      }
    },

    "sources.remove"(ws, id, params) {
      const sourceId = typeof params.id === "string" ? params.id : "";
      if (!sourceId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      const removed = registry.removeSource(sourceId);
      broadcast("sourcesChanged", { sources: registry.listSources() });
      sendResult(ws, id, { removed, sources: registry.listSources() });
    },

    "memory.search"(ws, id, params) {
      const query = typeof params.query === "string" ? params.query : "";
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : 10;
      sendResult(ws, id, { hits: memory.searchSessions(query, limit) });
    },

    "cron.list"(ws, id) {
      sendResult(ws, id, { jobs: scheduler.listJobs() });
    },

    async "cron.create"(ws, id, params) {
      const name = typeof params.name === "string" ? params.name.trim() : "";
      const cronExpr = typeof params.cronExpr === "string" ? params.cronExpr : "";
      const prompt = typeof params.prompt === "string" ? params.prompt : "";
      if (!name || !cronExpr || !prompt.trim()) {
        sendError(ws, id, -32602, "name, cronExpr and prompt are required.");
        return;
      }
      const result = await scheduler.createJob({
        agentId: "operator",
        sessionId: "gateway",
        name,
        cronExpr,
        timezone:
          typeof params.timezone === "string" ? params.timezone : undefined,
        prompt,
        regulatoryMode: params.regulatoryMode === true,
        targetChannel:
          typeof params.targetChannel === "string" ? params.targetChannel : "web",
        targetRecipient:
          typeof params.targetRecipient === "string"
            ? params.targetRecipient
            : undefined,
      });
      if (result.created) broadcast("cronChanged", { jobs: scheduler.listJobs() });
      sendResult(ws, id, result);
    },

    "cron.delete"(ws, id, params) {
      const jobId = typeof params.id === "string" ? params.id : "";
      if (!jobId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      const deleted = scheduler.deleteJob(jobId);
      if (deleted) broadcast("cronChanged", { jobs: scheduler.listJobs() });
      sendResult(ws, id, { deleted, jobs: scheduler.listJobs() });
    },

    async "cron.trigger"(ws, id, params) {
      const jobId = typeof params.id === "string" ? params.id : "";
      if (!jobId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      const result = await scheduler.triggerJob(jobId);
      sendResult(ws, id, result);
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
    scheduler.close();
    memory.close();
    registry.close();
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
