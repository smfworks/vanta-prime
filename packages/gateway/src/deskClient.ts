import crypto from "node:crypto";
import net from "node:net";

export interface DeskConfig {
  url: string;
  token: string;
  allowRemote?: boolean;
  timeoutMs?: number;
}

export type DeskConfigState =
  | { configured: false; reason?: string }
  | { configured: true; config: DeskConfig }
  | { configured: true; config: null; error: string };

export interface DeskHealthResponse {
  status: string;
  protocol: string;
}

export interface DeskDoctorResult {
  protocol: string;
  version: string;
  os: string;
  arch: string;
  adapter: string;
  readiness: string;
  sessions_active: number;
  pending_approvals: number;
}

export type DeskScopeState = "off" | "allow" | "ask";

export interface DeskSessionCreateParams {
  caller?: string;
  scopes?: Record<string, DeskScopeState>;
  ttl_seconds?: number;
}

export interface DeskSessionSummary {
  session_id: string;
  caller: string;
  scopes: Record<string, string>;
  expires_at: string;
}

export interface DeskSessionRevokeResult {
  revoked: boolean;
  session_id: string;
  cancelled_approvals?: number;
}

export interface DeskRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DeskDisplayInfo {
  display_id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary?: boolean;
}

export interface DeskFrameInfo {
  media_type?: "image/png" | "image/jpeg" | string;
  width?: number;
  height?: number;
  data_base64?: string;
  artifact_ref?: string;
  redactions?: DeskRect[];
}

export interface DeskWindowInfo {
  window_id: string;
  app_id: string;
  title?: string;
  bounds: DeskRect;
  window_hash: string;
  minimized?: boolean;
  protected?: boolean;
}

export interface DeskSensitiveState {
  active?: boolean;
  reason?: string;
  reasons?: string[];
  redacted?: boolean;
  [key: string]: unknown;
}

export interface DeskObservation {
  observation_id: string;
  session_id: string;
  plane: string;
  captured_at: string;
  expires_at?: string;
  coordinate_space: string;
  scale_factor?: number;
  displays: DeskDisplayInfo[];
  focused_window_id?: string | null;
  screen_hash: string;
  frame?: DeskFrameInfo;
  windows: DeskWindowInfo[];
  accessibility_tree?: unknown;
  browser?: unknown;
  sensitive_state?: DeskSensitiveState | string;
}

export interface DeskActParams {
  session_id: string;
  plane: "computer" | "browser" | string;
  action_type: string;
  action_id?: string;
  observation_id?: string;
  target?: Record<string, unknown>;
  args?: Record<string, unknown>;
  timeout_ms?: number;
  approval_token?: string;
  reason?: string;
}

export interface DeskApprovalCard {
  approval_id: string;
  session_id: string;
  action_id: string;
  action_type: string;
  plane: string;
  scope: string;
  summary: string;
  args_sha256: string;
  observation_id?: string;
  observation_hash?: string;
  created_at: string;
  expires_at: string;
  status: "pending" | "approved" | "denied" | "expired" | string;
  resolved_at?: string;
  approver?: string;
}

export interface DeskActionResult {
  action_id?: string;
  state: string;
  approval_id?: string;
  scope?: string;
  args_sha256?: string;
  error?: unknown;
  [key: string]: unknown;
}

export interface DeskActResponse {
  result?: DeskActionResult;
  approval_card?: DeskApprovalCard;
  state?: string;
  approval_id?: string;
  [key: string]: unknown;
}

export interface DeskApprovalsListParams {
  session_id?: string;
  include_resolved?: boolean;
}

export interface DeskApprovalDecideParams {
  approval_id: string;
  decision: "approve" | "deny";
  approver?: string;
  execute?: boolean;
  reason?: string;
}

export interface DeskApprovalDecideResult {
  approval_card: DeskApprovalCard;
  execution_result?: DeskActionResult;
}

export interface DeskAuditVerifyResult {
  valid: boolean;
  verified_count: number;
  broken_at_id?: number | null;
  error?: string | null;
  [key: string]: unknown;
}

export type DeskFetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const DEFAULT_TIMEOUT_MS = 15_000;

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function sanitizeDeskMessage(message: string, token?: string): string {
  let out = message;
  if (token && token.length > 0) {
    out = out.split(token).join("[REDACTED]");
  }
  out = out.replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]");
  return out;
}

export function parseDeskConfig(
  explicit?: DeskConfig | null,
  env: NodeJS.ProcessEnv = process.env
): DeskConfigState {
  if (explicit === null) {
    return { configured: false };
  }

  const rawUrl = (explicit?.url ?? env.VANTA_DESK_URL ?? "").trim();
  if (!rawUrl) {
    return { configured: false };
  }

  const allowRemote =
    explicit?.allowRemote ??
    (env.VANTA_DESK_ALLOW_REMOTE === "1" ||
      env.VANTA_DESK_ALLOW_REMOTE?.toLowerCase() === "true");

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      configured: true,
      config: null,
      error: "VANTA_DESK_URL must be a valid http:// or https:// URL.",
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      configured: true,
      config: null,
      error: "VANTA_DESK_URL must use http:// or https://.",
    };
  }

  if (!allowRemote && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return {
      configured: true,
      config: null,
      error:
        "VANTA_DESK_URL must target a loopback address (127.0.0.1, localhost, or ::1) unless VANTA_DESK_ALLOW_REMOTE=1 is explicitly set.",
    };
  }

  const token = (
    explicit?.token ??
    env.VANTA_DESK_GATEWAY_TOKEN ??
    env.VANTA_DESK_TOKEN ??
    ""
  ).trim();
  if (!token) {
    return {
      configured: true,
      config: null,
      error:
        "VANTA_DESK_GATEWAY_TOKEN (or VANTA_DESK_TOKEN) must be set when VANTA_DESK_URL is configured.",
    };
  }

  const normalizedUrl = parsed.toString().replace(/\/+$/, "");
  return {
    configured: true,
    config: {
      url: normalizedUrl,
      token,
      allowRemote,
      timeoutMs: explicit?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    },
  };
}


function isHttpParserError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const check = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    const name = "name" in value ? String((value as { name?: unknown }).name) : "";
    const msg = "message" in value ? String((value as { message?: unknown }).message) : "";
    return (
      name === "HTTPParserError" ||
      /Unexpected space after start line|Invalid header token|HPE_INVALID_HEADER_TOKEN/i.test(msg)
    );
  };
  return check(err) || ("cause" in err && check((err as { cause?: unknown }).cause));
}

async function rawHttp1Fallback(
  urlStr: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ status: number; text: string }> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== "http:") {
    throw new Error("Raw HTTP/1.1 fallback is only supported for http:// URLs.");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parsed.port ? Number(parsed.port) : 80;
  const method = (init.method ?? "GET").toUpperCase();
  const bodyStr = typeof init.body === "string" ? init.body : "";
  const bodyBuf = Buffer.from(bodyStr, "utf8");
  const reqPath = `${parsed.pathname || "/"}${parsed.search || ""}`;

  const headerLines = [
    `${method} ${reqPath} HTTP/1.1`,
    `Host: ${parsed.host}`,
    "Connection: close",
  ];
  const headers = (init.headers ?? {}) as Record<string, string>;
  for (const [k, v] of Object.entries(headers)) {
    headerLines.push(`${k}: ${v}`);
  }
  if (bodyBuf.length > 0) {
    headerLines.push(`Content-Length: ${bodyBuf.length}`);
  }
  const headBuf = Buffer.from(headerLines.join("\r\n") + "\r\n\r\n", "utf8");

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn();
    };
    socket.setTimeout(timeoutMs, () => {
      finish(() => reject(new Error("Vanta Desk gateway request timed out.")));
    });
    socket.on("error", (err) => finish(() => reject(err)));
    socket.on("connect", () => {
      socket.write(headBuf);
      if (bodyBuf.length > 0) socket.write(bodyBuf);
    });
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => {
      finish(() => {
        const raw = Buffer.concat(chunks);
        const sep = raw.indexOf("\r\n\r\n");
        if (sep < 0) {
          reject(new Error("Malformed HTTP/1.1 response from Vanta Desk gateway."));
          return;
        }
        const statusLine = raw.subarray(0, raw.indexOf("\r\n")).toString("utf8");
        const match = /^HTTP\/1\.[01]\s+(\d{3})/.exec(statusLine);
        if (!match) {
          reject(new Error("Invalid HTTP status line from Vanta Desk gateway."));
          return;
        }
        const status = Number(match[1]);
        const text = raw.subarray(sep + 4).toString("utf8");
        resolve({ status, text });
      });
    });
  });
}

export class DeskClientError extends Error {
  readonly code: number | string;
  readonly status?: number;
  readonly deskCode?: string;

  constructor(
    message: string,
    opts?: { code?: number | string; status?: number; deskCode?: string }
  ) {
    super(message);
    this.name = "DeskClientError";
    this.code = opts?.code ?? "DESK_ERROR";
    this.status = opts?.status;
    this.deskCode = opts?.deskCode;
  }
}

interface OwnedDeskSession {
  owner: string;
  /** Scopes the gateway requested; the upstream echo never widens these. */
  grantedScopes: Record<string, DeskScopeState>;
  expiresAt: number;
}

export class DeskClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: DeskFetchLike;
  private readonly trackedSessions = new Map<string, DeskSessionSummary>();
  /**
   * Server-side ownership of agent-created sessions. Sessions absent here
   * (operator-created, expired, revoked, or from before a restart) are
   * inaccessible to every agent.
   */
  private readonly ownedSessions = new Map<string, OwnedDeskSession>();
  private nextRpcId = 1;

  constructor(config: DeskConfig, fetchImpl: DeskFetchLike = fetch) {
    const validated = parseDeskConfig(config);
    if (!validated.configured || !validated.config) {
      throw new DeskClientError(
        validated.configured ? validated.error : "Vanta Desk URL is required.",
        { code: "DESK_CONFIG_INVALID" }
      );
    }
    this.baseUrl = validated.config.url;
    this.token = validated.config.token;
    this.timeoutMs = validated.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = fetchImpl;
  }

  getUrl(): string {
    return this.baseUrl;
  }

  private pruneExpiredSessions(): void {
    const now = Date.now();
    for (const [id, session] of this.trackedSessions.entries()) {
      const exp = Date.parse(session.expires_at);
      if (Number.isFinite(exp) && exp <= now) {
        this.trackedSessions.delete(id);
      }
    }
    for (const [id, owned] of this.ownedSessions.entries()) {
      if (owned.expiresAt <= now) this.ownedSessions.delete(id);
    }
  }

  private ownedSession(owner: string, sessionId: string): OwnedDeskSession {
    this.pruneExpiredSessions();
    const owned = this.ownedSessions.get(sessionId);
    if (!owner || !owned || owned.owner !== owner) {
      // Same answer for foreign and unknown ids, so ids cannot be probed.
      throw new DeskClientError(
        "DESK_SESSION_DENIED: no active Vanta Desk session with that id belongs to this agent.",
        { code: "DESK_SESSION_DENIED", status: 403 }
      );
    }
    return owned;
  }

  /** Scopes granted to a session owned by `owner`; throws for any other session. */
  ownedSessionScopes(
    owner: string,
    sessionId: string
  ): Readonly<Record<string, DeskScopeState>> {
    return { ...this.ownedSession(owner, sessionId).grantedScopes };
  }

  async createOwnedSession(
    owner: string,
    params: Required<DeskSessionCreateParams>
  ): Promise<DeskSessionSummary> {
    if (!owner) {
      throw new DeskClientError("DESK_SESSION_DENIED: session owner is required.", {
        code: "DESK_SESSION_DENIED",
        status: 403,
      });
    }
    this.pruneExpiredSessions();
    const grantedScopes = { ...params.scopes };
    const summary = await this.createSession({ ...params, scopes: grantedScopes });
    if (typeof summary.session_id !== "string" || !summary.session_id) {
      throw new DeskClientError("Vanta Desk did not return a session_id.", {
        code: "DESK_INVALID_RESPONSE",
      });
    }
    const localExpiry = Date.now() + params.ttl_seconds * 1000;
    const remoteExpiry = Date.parse(summary.expires_at);
    this.ownedSessions.set(summary.session_id, {
      owner,
      grantedScopes,
      expiresAt: Number.isFinite(remoteExpiry)
        ? Math.min(remoteExpiry, localExpiry)
        : localExpiry,
    });
    return summary;
  }

  async listOwnedSessions(
    owner: string
  ): Promise<{ sessions: DeskSessionSummary[]; sessions_active: number }> {
    const { sessions } = await this.listSessions();
    this.pruneExpiredSessions();
    const mine = sessions.filter(
      (s) => owner && this.ownedSessions.get(s.session_id)?.owner === owner
    );
    return { sessions: mine, sessions_active: mine.length };
  }

  async revokeOwnedSession(
    owner: string,
    sessionId: string
  ): Promise<DeskSessionRevokeResult> {
    this.ownedSession(owner, sessionId);
    return this.revokeSession(sessionId);
  }

  async observeOwned(owner: string, sessionId: string): Promise<DeskObservation> {
    this.ownedSession(owner, sessionId);
    return this.observe(sessionId);
  }

  async actOwned(
    owner: string,
    params: Omit<DeskActParams, "approval_token">
  ): Promise<DeskActResponse> {
    this.ownedSession(owner, params.session_id);
    return this.act({ ...params, approval_token: undefined });
  }

  async listOwnedApprovals(
    owner: string,
    params: DeskApprovalsListParams = {}
  ): Promise<{ approvals: DeskApprovalCard[] }> {
    if (params.session_id !== undefined) {
      this.ownedSession(owner, params.session_id);
    }
    const result = await this.listApprovals(params);
    this.pruneExpiredSessions();
    const approvals = (Array.isArray(result?.approvals) ? result.approvals : []).filter(
      (card) =>
        Boolean(owner) &&
        this.ownedSessions.get(card.session_id)?.owner === owner &&
        (params.session_id === undefined || card.session_id === params.session_id)
    );
    return { approvals };
  }

  private async requestJson<T>(
    pathname: string,
    init: RequestInit
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let status: number;
      let ok: boolean;
      let rawText: string;
      try {
        const response = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
          ...init,
          signal: controller.signal,
          redirect: "error",
        });
        status = response.status;
        ok = response.ok;
        rawText = await response.text();
      } catch (fetchErr) {
        if (this.fetchImpl === fetch && isHttpParserError(fetchErr)) {
          const fallback = await rawHttp1Fallback(
            `${this.baseUrl}${pathname}`,
            init,
            this.timeoutMs
          );
          status = fallback.status;
          ok = status >= 200 && status < 300;
          rawText = fallback.text;
        } else {
          throw fetchErr;
        }
      }
      if (!ok) {
        let msg = `Vanta Desk gateway returned HTTP ${status}`;
        try {
          const parsed = JSON.parse(rawText) as { error?: unknown };
          if (typeof parsed.error === "string" && parsed.error) {
            msg = parsed.error;
          }
        } catch {
          // keep status message
        }
        throw new DeskClientError(sanitizeDeskMessage(msg, this.token), {
          code: "DESK_HTTP_ERROR",
          status,
        });
      }
      try {
        return JSON.parse(rawText) as T;
      } catch {
        throw new DeskClientError("Vanta Desk gateway returned invalid JSON.", {
          code: "DESK_INVALID_JSON",
          status,
        });
      }
    } catch (err) {
      if (err instanceof DeskClientError) {
        throw err;
      }
      const message =
        err instanceof Error ? err.message : "Failed to reach Vanta Desk gateway.";
      throw new DeskClientError(sanitizeDeskMessage(message, this.token), {
        code: "DESK_UNREACHABLE",
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async rpc<T>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const id = this.nextRpcId++;
    const payload = await this.requestJson<{
      jsonrpc?: string;
      id?: number | string | null;
      result?: T;
      error?: {
        code?: number;
        message?: string;
        data?: { desk_code?: string };
      };
    }>("/rpc", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      }),
    });

    if (payload.error) {
      throw new DeskClientError(
        sanitizeDeskMessage(
          payload.error.message ?? `Vanta Desk RPC '${method}' failed.`,
          this.token
        ),
        {
          code: payload.error.code ?? "DESK_RPC_ERROR",
          deskCode: payload.error.data?.desk_code,
        }
      );
    }
    return payload.result as T;
  }

  async healthz(): Promise<DeskHealthResponse> {
    return this.requestJson<DeskHealthResponse>("/healthz", {
      method: "GET",
    });
  }

  async doctor(): Promise<DeskDoctorResult> {
    return this.rpc<DeskDoctorResult>("desk.doctor", {});
  }

  async createSession(
    params: DeskSessionCreateParams = {}
  ): Promise<DeskSessionSummary> {
    const result = await this.rpc<{
      session_id: string;
      token?: string;
      caller?: string;
      scopes?: Record<string, string>;
      expires_at?: string;
    }>("desk.session.create", {
      caller: params.caller ?? "vanta-prime",
      scopes: params.scopes ?? { "desk.screen.observe": "allow" },
      ttl_seconds: params.ttl_seconds ?? 300,
    });
    const summary: DeskSessionSummary = {
      session_id: result.session_id,
      caller: result.caller ?? params.caller ?? "vanta-prime",
      scopes: result.scopes ?? {},
      expires_at: result.expires_at ?? "",
    };
    this.trackedSessions.set(summary.session_id, summary);
    return summary;
  }

  async listSessions(): Promise<{
    sessions: DeskSessionSummary[];
    sessions_active?: number;
  }> {
    this.pruneExpiredSessions();
    try {
      const remote = await this.rpc<{
        sessions?: Array<{
          session_id: string;
          caller?: string;
          scopes?: Record<string, string>;
          expires_at?: string;
        }>;
      }>("desk.session.list", {});
      if (Array.isArray(remote?.sessions)) {
        const sanitized = remote.sessions.map((s) => ({
          session_id: s.session_id,
          caller: s.caller ?? "unknown",
          scopes: s.scopes ?? {},
          expires_at: s.expires_at ?? "",
        }));
        return {
          sessions: sanitized,
          sessions_active: sanitized.length,
        };
      }
    } catch (err) {
      // vanta-desk v0.1.0 does not expose desk.session.list (-32601).
      // Fall back to sessions tracked by this client plus active count from desk.doctor.
      const isMethodNotFound =
        err instanceof DeskClientError &&
        (err.code === -32601 || /unknown method/i.test(err.message));
      if (!isMethodNotFound) {
        throw err;
      }
    }
    let sessionsActive: number | undefined;
    try {
      const doc = await this.doctor();
      sessionsActive = doc.sessions_active;
    } catch {
      // best effort
    }
    return {
      sessions: [...this.trackedSessions.values()],
      sessions_active: sessionsActive,
    };
  }

  async revokeSession(sessionId: string): Promise<DeskSessionRevokeResult> {
    const result = await this.rpc<DeskSessionRevokeResult>(
      "desk.session.revoke",
      { session_id: sessionId }
    );
    this.trackedSessions.delete(sessionId);
    this.ownedSessions.delete(sessionId);
    return result;
  }

  async observe(sessionId: string): Promise<DeskObservation> {
    return this.rpc<DeskObservation>("desk.observe", {
      session_id: sessionId,
    });
  }

  async act(params: DeskActParams): Promise<DeskActResponse> {
    return this.rpc<DeskActResponse>("desk.act", {
      session_id: params.session_id,
      plane: params.plane,
      action_type: params.action_type,
      ...(params.action_id ? { action_id: params.action_id } : {}),
      ...(params.observation_id ? { observation_id: params.observation_id } : {}),
      ...(params.target ? { target: params.target } : {}),
      ...(params.args ? { args: params.args } : {}),
      ...(params.timeout_ms !== undefined ? { timeout_ms: params.timeout_ms } : {}),
      ...(params.approval_token ? { approval_token: params.approval_token } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
    });
  }

  async listApprovals(
    params: DeskApprovalsListParams = {}
  ): Promise<{ approvals: DeskApprovalCard[] }> {
    return this.rpc<{ approvals: DeskApprovalCard[] }>("desk.approvals.list", {
      ...(params.session_id ? { session_id: params.session_id } : {}),
      ...(params.include_resolved !== undefined
        ? { include_resolved: params.include_resolved }
        : {}),
    });
  }

  async decideApproval(
    params: DeskApprovalDecideParams
  ): Promise<DeskApprovalDecideResult> {
    const result = await this.rpc<{
      approval_card: DeskApprovalCard;
      approval_token?: string;
      execution_result?: DeskActionResult;
    }>("desk.approvals.resolve", {
      approval_id: params.approval_id,
      decision: params.decision,
      ...(params.approver ? { approver: params.approver } : {}),
      ...(params.execute !== undefined ? { execute: params.execute } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
    });
    // Never forward single-use approval tokens back to browser callers.
    return {
      approval_card: result.approval_card,
      ...(result.execution_result
        ? { execution_result: result.execution_result }
        : {}),
    };
  }

  async verifyAudit(): Promise<DeskAuditVerifyResult> {
    return this.rpc<DeskAuditVerifyResult>("desk.audit.verify", {});
  }
}

export function summarizeObservationForLlm(
  obs: DeskObservation,
  opts?: { includeImageBase64?: boolean; maxImageBase64Chars?: number }
): Record<string, unknown> {
  const focusedWindow = obs.windows?.find(
    (w) => w.window_id === obs.focused_window_id
  );
  const frameB64 = obs.frame?.data_base64;
  const maxChars = opts?.maxImageBase64Chars ?? 65_536;
  const includeB64 = Boolean(opts?.includeImageBase64);
  const imageSha256 = frameB64
    ? crypto.createHash("sha256").update(frameB64, "base64").digest("hex")
    : undefined;

  return {
    observation_id: obs.observation_id,
    session_id: obs.session_id,
    plane: obs.plane,
    captured_at: obs.captured_at,
    coordinate_space: obs.coordinate_space,
    scale_factor: obs.scale_factor ?? 1,
    displays: obs.displays ?? [],
    focused_window_id: obs.focused_window_id ?? null,
    focused_window: focusedWindow
      ? {
          window_id: focusedWindow.window_id,
          app_id: focusedWindow.app_id,
          title: focusedWindow.title,
          bounds: focusedWindow.bounds,
          protected: focusedWindow.protected,
        }
      : null,
    window_count: obs.windows?.length ?? 0,
    screen_hash: obs.screen_hash,
    sensitive_state: obs.sensitive_state ?? null,
    frame: obs.frame
      ? {
          media_type: obs.frame.media_type ?? "image/png",
          width: obs.frame.width ?? null,
          height: obs.frame.height ?? null,
          redactions_count: obs.frame.redactions?.length ?? 0,
          has_image: Boolean(frameB64),
          image_bytes_approx: frameB64 ? Math.floor((frameB64.length * 3) / 4) : 0,
          image_sha256: imageSha256 ?? null,
          ...(includeB64 && frameB64
            ? frameB64.length <= maxChars
              ? { data_base64: frameB64 }
              : {
                  data_base64_truncated: true,
                  data_base64_chars: frameB64.length,
                  max_allowed_chars: maxChars,
                }
            : {}),
        }
      : null,
  };
}
