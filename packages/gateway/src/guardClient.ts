import crypto from "node:crypto";
import type http from "node:http";
import net from "node:net";

export const GUARD_PROTOCOL = "vanta.guard/v1";

export type GuardRisk = "low" | "medium" | "high";
export type GuardDecision =
  | "ALLOW_ONCE"
  | "ALLOW_SESSION"
  | "DENY"
  | "ABORT_TASK";
export type GuardVia =
  | "session_grant"
  | "prompt"
  | "timeout"
  | "halted"
  | "fail_closed";

export type GuardTransport = "http" | "unix";

export interface GuardConfig {
  /** Loopback HTTP URL (e.g. http://127.0.0.1:18791). Non-loopback URLs are rejected. */
  url?: string;
  /** Bearer token for loopback HTTP RPC. Required when url is set. */
  token?: string;
  /** Optional Unix domain socket path (Unix only). */
  socketPath?: string;
  /** Request timeout in milliseconds (default 65_000 to allow prompt waits). */
  timeoutMs?: number;
}

export interface GuardConfigState {
  configured: boolean;
  config?: GuardConfig | null;
  error?: string;
}

export interface GuardPublicSummary {
  configured: boolean;
  protocol: string;
  transport: GuardTransport | null;
  url: string | null;
  socket: string | null;
  error?: string;
}

export interface GuardApproveParams {
  request_id?: string;
  task_id: string;
  addon: string;
  tool: string;
  risk: GuardRisk;
  summary: string;
  arguments?: unknown;
  timeout_secs?: number;
}

export interface GuardApprovalResponse {
  protocol: string;
  request_id: string;
  decision: GuardDecision;
  reason: string;
  audit_id: number;
  audit_hash: string;
  decided_at: string;
  via: GuardVia;
}

export interface GuardToolOutcome {
  request_id: string;
  task_id: string;
  addon: string;
  tool: string;
  status: "ok" | "error" | "aborted" | string;
  exit_code?: number;
  detail?: unknown;
}

export interface GuardHealthResponse {
  status: string;
  protocol: string;
  version?: string;
  halted: boolean;
  audit_entries?: number;
  pending_prompts?: number;
  session_grants_count?: number;
  indicator?: string;
}

export interface GuardStatusSnapshot {
  configured: boolean;
  protocol: string;
  transport: GuardTransport | null;
  url: string | null;
  socket: string | null;
  reachable: boolean;
  halted?: boolean;
  version?: string;
  audit_entries?: number;
  pending_prompts?: number;
  session_grants_count?: number;
  indicator?: string;
  prompt_backend?: string;
  error?: string;
}

export type GuardFetchLike = (
  input: string,
  init?: RequestInit
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const VALID_DECISIONS = new Set<GuardDecision>([
  "ALLOW_ONCE",
  "ALLOW_SESSION",
  "DENY",
  "ABORT_TASK",
]);
const VALID_VIAS = new Set<GuardVia>([
  "session_grant",
  "prompt",
  "timeout",
  "halted",
  "fail_closed",
]);
const DEFAULT_GUARD_TIMEOUT_MS = 65_000;
const HEALTH_TIMEOUT_MS = 5_000;

/**
 * Parses Vanta Guard configuration from explicit options or environment
 * variables (`VANTA_GUARD_URL`, `VANTA_GUARD_TOKEN`, `VANTA_GUARD_SOCKET`).
 *
 * Strictly enforces loopback-only URLs with no remote override (fail closed).
 */
export function parseGuardConfig(
  explicit?: GuardConfig | null,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): GuardConfigState {
  if (explicit === null) {
    return { configured: false };
  }

  const rawSocket = (explicit?.socketPath ?? env.VANTA_GUARD_SOCKET ?? "").trim();
  const rawUrl = (explicit?.url ?? env.VANTA_GUARD_URL ?? "").trim();

  if (!rawSocket && !rawUrl) {
    return { configured: false };
  }

  if (rawSocket && !rawUrl) {
    if (platform === "win32") {
      return {
        configured: true,
        config: null,
        error: "VANTA_GUARD_SOCKET is only supported on Unix platforms.",
      };
    }
    return {
      configured: true,
      config: {
        socketPath: rawSocket,
        timeoutMs: explicit?.timeoutMs ?? DEFAULT_GUARD_TIMEOUT_MS,
      },
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      configured: true,
      config: null,
      error: "VANTA_GUARD_URL must be a valid http:// or https:// loopback URL.",
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      configured: true,
      config: null,
      error: "VANTA_GUARD_URL must use http:// or https://.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      configured: true,
      config: null,
      error: "VANTA_GUARD_URL must not embed credentials.",
    };
  }

  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return {
      configured: true,
      config: null,
      error:
        "VANTA_GUARD_URL must target a loopback address (127.0.0.1, localhost, or ::1).",
    };
  }

  const token = (explicit?.token ?? env.VANTA_GUARD_TOKEN ?? "").trim();
  if (!token) {
    return {
      configured: true,
      config: null,
      error:
        "VANTA_GUARD_TOKEN must be set when VANTA_GUARD_URL is configured.",
    };
  }

  const normalizedUrl = parsed.toString().replace(/\/+$/, "");
  return {
    configured: true,
    config: {
      url: normalizedUrl,
      token,
      socketPath: rawSocket && platform !== "win32" ? rawSocket : undefined,
      timeoutMs: explicit?.timeoutMs ?? DEFAULT_GUARD_TIMEOUT_MS,
    },
  };
}

/**
 * Returns a token-free public summary suitable for /health, system.status, and logs.
 */
export function publicGuardSummary(state: GuardConfigState): GuardPublicSummary {
  if (!state.configured) {
    return {
      configured: false,
      protocol: GUARD_PROTOCOL,
      transport: null,
      url: null,
      socket: null,
    };
  }
  if (!state.config) {
    return {
      configured: true,
      protocol: GUARD_PROTOCOL,
      transport: null,
      url: null,
      socket: null,
      error: state.error ?? "Invalid Vanta Guard configuration.",
    };
  }
  const transport: GuardTransport = state.config.socketPath ? "unix" : "http";
  return {
    configured: true,
    protocol: GUARD_PROTOCOL,
    transport,
    url: state.config.url ?? null,
    socket: state.config.socketPath ?? null,
  };
}

function failClosedResponse(requestId: string, reason: string): GuardApprovalResponse {
  return {
    protocol: GUARD_PROTOCOL,
    request_id: requestId,
    decision: "DENY",
    reason,
    audit_id: 0,
    audit_hash: "",
    decided_at: new Date().toISOString(),
    via: "fail_closed",
  };
}

function sanitizeErrorMessage(err: unknown, secret?: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (secret && secret.length > 0) {
    return raw.split(secret).join("[REDACTED]");
  }
  return raw;
}

function isUuidV4(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value
  );
}

function callUnixRpc(
  socketPath: string,
  payload: string,
  timeoutMs: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn();
    };

    socket.setTimeout(timeoutMs, () => {
      finish(() => reject(new Error("Vanta Guard Unix socket request timed out.")));
    });

    socket.on("error", (err) => {
      finish(() => reject(err));
    });

    socket.on("connect", () => {
      socket.write(`${payload}\n`);
    });

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newlineIdx = buffer.indexOf("\n");
      if (newlineIdx >= 0) {
        const line = buffer.slice(0, newlineIdx).trim();
        finish(() => resolve(line));
      }
    });

    socket.on("end", () => {
      finish(() => {
        const trimmed = buffer.trim();
        if (trimmed) {
          resolve(trimmed);
        } else {
          reject(new Error("Vanta Guard Unix socket closed without a response."));
        }
      });
    });
  });
}

export class GuardClient {
  private readonly url: string | undefined;
  private readonly token: string | undefined;
  private readonly socketPath: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchFn: GuardFetchLike;

  constructor(config: GuardConfig, fetchFn?: GuardFetchLike) {
    this.url = config.url;
    this.token = config.token;
    this.socketPath = config.socketPath;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_GUARD_TIMEOUT_MS;
    this.fetchFn =
      fetchFn ??
      ((input, init) =>
        globalThis.fetch(input, init) as Promise<{
          ok: boolean;
          status: number;
          text(): Promise<string>;
        }>);
  }

  get transport(): GuardTransport {
    return this.socketPath ? "unix" : "http";
  }

  private async rpc<T>(
    method: string,
    params: unknown,
    timeoutMs: number = this.timeoutMs
  ): Promise<T> {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params,
    });

    let rawText: string;
    if (this.socketPath) {
      rawText = await callUnixRpc(this.socketPath, body, timeoutMs);
    } else if (this.url && this.token) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      timer.unref?.();
      try {
        const res = await this.fetchFn(`${this.url}/rpc`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.token}`,
          },
          body,
          signal: controller.signal,
        });
        rawText = await res.text();
        if (!res.ok) {
          throw new Error(`Vanta Guard HTTP ${res.status}`);
        }
      } finally {
        clearTimeout(timer);
      }
    } else {
      throw new Error("Vanta Guard transport is not configured.");
    }

    let parsed: { result?: T; error?: { code?: number; message?: string } };
    try {
      parsed = JSON.parse(rawText) as {
        result?: T;
        error?: { code?: number; message?: string };
      };
    } catch {
      throw new Error("Vanta Guard returned invalid JSON.");
    }

    if (parsed.error) {
      throw new Error(
        `Vanta Guard RPC error: ${parsed.error.message ?? "unknown error"}`
      );
    }
    if (parsed.result === undefined) {
      throw new Error("Vanta Guard RPC response missing result.");
    }
    return parsed.result;
  }

  async health(timeoutMs: number = HEALTH_TIMEOUT_MS): Promise<GuardHealthResponse> {
    if (this.socketPath) {
      const st = await this.rpc<Record<string, unknown>>(
        "guard.status",
        {},
        timeoutMs
      );
      const halted = Boolean(st.halted);
      return {
        status: halted ? "halted" : "ok",
        protocol: String(st.protocol ?? GUARD_PROTOCOL),
        version: typeof st.version === "string" ? st.version : undefined,
        halted,
        audit_entries:
          typeof st.audit_entries === "number" ? st.audit_entries : undefined,
        pending_prompts:
          typeof st.pending_prompts === "number"
            ? st.pending_prompts
            : undefined,
        session_grants_count:
          typeof st.session_grants_count === "number"
            ? st.session_grants_count
            : undefined,
        indicator: typeof st.indicator === "string" ? st.indicator : undefined,
      };
    }

    if (!this.url) {
      throw new Error("Vanta Guard URL is not configured.");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const res = await this.fetchFn(`${this.url}/healthz`, {
        method: "GET",
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Vanta Guard /healthz returned HTTP ${res.status}`);
      }
      return JSON.parse(text) as GuardHealthResponse;
    } finally {
      clearTimeout(timer);
    }
  }

  async status(timeoutMs: number = HEALTH_TIMEOUT_MS): Promise<Record<string, unknown>> {
    return this.rpc<Record<string, unknown>>("guard.status", {}, timeoutMs);
  }

  async doctor(timeoutMs: number = HEALTH_TIMEOUT_MS): Promise<Record<string, unknown>> {
    return this.rpc<Record<string, unknown>>("guard.doctor", {}, timeoutMs);
  }

  /**
   * Synchronously asks Vanta Guard to approve an elevated action.
   *
   * Strictly fail-closed (NFR-03): any transport error, auth error, timeout,
   * or malformed response returns DENY with via="fail_closed".
   */
  async approve(params: GuardApproveParams): Promise<GuardApprovalResponse> {
    const requestId =
      params.request_id && isUuidV4(params.request_id)
        ? params.request_id
        : crypto.randomUUID();

    const payload: Record<string, unknown> = {
      request_id: requestId,
      task_id: params.task_id,
      addon: params.addon,
      tool: params.tool,
      risk: params.risk,
      summary: params.summary,
      arguments: params.arguments ?? {},
    };
    if (typeof params.timeout_secs === "number" && Number.isFinite(params.timeout_secs)) {
      payload.timeout_secs = Math.max(1, Math.min(600, Math.round(params.timeout_secs)));
    }

    try {
      const raw = await this.rpc<Partial<GuardApprovalResponse>>(
        "guard.approve",
        payload,
        this.timeoutMs
      );
      if (
        !raw ||
        typeof raw !== "object" ||
        typeof raw.decision !== "string" ||
        !VALID_DECISIONS.has(raw.decision as GuardDecision)
      ) {
        return failClosedResponse(
          requestId,
          "Vanta Guard returned an invalid decision; failing closed."
        );
      }
      const via: GuardVia =
        typeof raw.via === "string" && VALID_VIAS.has(raw.via as GuardVia)
          ? (raw.via as GuardVia)
          : "prompt";
      return {
        protocol:
          typeof raw.protocol === "string" ? raw.protocol : GUARD_PROTOCOL,
        request_id:
          typeof raw.request_id === "string" ? raw.request_id : requestId,
        decision: raw.decision as GuardDecision,
        reason:
          typeof raw.reason === "string"
            ? raw.reason
            : raw.decision,
        audit_id: typeof raw.audit_id === "number" ? raw.audit_id : 0,
        audit_hash: typeof raw.audit_hash === "string" ? raw.audit_hash : "",
        decided_at:
          typeof raw.decided_at === "string"
            ? raw.decided_at
            : new Date().toISOString(),
        via,
      };
    } catch (err: unknown) {
      return failClosedResponse(
        requestId,
        `Vanta Guard unreachable or failed: ${sanitizeErrorMessage(err, this.token)}`
      );
    }
  }

  /**
   * Best-effort audit outcome recording after an approved action executes.
   * Never throws; errors are swallowed so tool execution is unaffected.
   */
  async recordOutcome(outcome: GuardToolOutcome): Promise<void> {
    try {
      await this.rpc("guard.audit.outcome", outcome, HEALTH_TIMEOUT_MS);
    } catch {
      // Best-effort only.
    }
  }
}

export interface GuardService {
  state: GuardConfigState;
  client: GuardClient | null;
}

export async function probeGuardStatus(
  service: GuardService
): Promise<GuardStatusSnapshot> {
  const summary = publicGuardSummary(service.state);
  if (!service.state.configured) {
    return {
      ...summary,
      reachable: false,
    };
  }
  if (!service.client) {
    return {
      ...summary,
      reachable: false,
      error: service.state.error ?? "Vanta Guard configuration is invalid.",
    };
  }
  try {
    const health = await service.client.health(HEALTH_TIMEOUT_MS);
    return {
      ...summary,
      reachable: true,
      halted: health.halted,
      version: health.version,
      audit_entries: health.audit_entries,
      pending_prompts: health.pending_prompts,
      session_grants_count: health.session_grants_count,
      indicator: health.indicator,
    };
  } catch (err: unknown) {
    return {
      ...summary,
      reachable: false,
      error: sanitizeErrorMessage(err, service.state.config?.token),
    };
  }
}

export async function handleGuardHttp(
  req: http.IncomingMessage,
  service: GuardService,
  respond: (status: number, body: object) => void
): Promise<void> {
  const pathname = (req.url ?? "/").split("?")[0];
  if (req.method === "GET" && pathname === "/api/guard/status") {
    const snapshot = await probeGuardStatus(service);
    respond(200, snapshot);
    return;
  }
  respond(404, { error: "Not found" });
}
