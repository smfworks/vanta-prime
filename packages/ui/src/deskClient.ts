export interface DeskDoctorInfo {
  protocol: string;
  version: string;
  os: string;
  arch: string;
  adapter: string;
  readiness: string;
  sessions_active: number;
  pending_approvals: number;
}

export interface DeskStatusResponse {
  configured: boolean;
  healthy: boolean;
  protocol?: string;
  doctor?: DeskDoctorInfo;
  error?: string;
}

export interface DeskSessionItem {
  session_id: string;
  caller: string;
  scopes: Record<string, string>;
  expires_at: string;
}

export interface DeskSessionsResponse {
  sessions: DeskSessionItem[];
  sessions_active?: number;
}

export interface DeskDisplayItem {
  display_id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary?: boolean;
}

export interface DeskWindowItem {
  window_id: string;
  app_id: string;
  title?: string;
  protected?: boolean;
}

export interface DeskObserveResponse {
  observation_id: string;
  session_id: string;
  plane: string;
  captured_at: string;
  coordinate_space: string;
  scale_factor: number;
  displays: DeskDisplayItem[];
  focused_window_id: string | null;
  focused_window: DeskWindowItem | null;
  windows: DeskWindowItem[];
  screen_hash: string;
  sensitive_state: Record<string, unknown> | string | null;
  frame_width: number | null;
  frame_height: number | null;
  redactions_count: number;
  image_data_url: string | null;
}

export interface DeskApprovalItem {
  approval_id: string;
  session_id: string;
  action_id: string;
  action_type: string;
  plane: string;
  scope: string;
  summary: string;
  created_at: string;
  expires_at: string;
  status: string;
  resolved_at?: string;
  approver?: string;
}

export interface DeskApprovalsResponse {
  approvals: DeskApprovalItem[];
}

export interface DeskAuditVerifyResponse {
  valid: boolean;
  verified_count: number;
  broken_at_id?: number | null;
  error?: string | null;
}

export class DeskApiClient {
  constructor(
    private readonly base: string,
    private readonly token: string
  ) {}

  private async request<T>(
    path: string,
    method: "GET" | "POST" = "GET",
    body?: Record<string, unknown>
  ): Promise<T> {
    const url = `${this.base.replace(/\/+$/, "")}/api/desk${path}`;
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // handled below
    }
    if (!response.ok) {
      const msg =
        parsed &&
        typeof parsed === "object" &&
        "error" in parsed &&
        typeof (parsed as { error?: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : `Request failed (HTTP ${response.status})`;
      throw new Error(msg);
    }
    return parsed as T;
  }

  getStatus(): Promise<DeskStatusResponse> {
    return this.request<DeskStatusResponse>("/status", "GET");
  }

  listSessions(): Promise<DeskSessionsResponse> {
    return this.request<DeskSessionsResponse>("/sessions", "GET");
  }

  createReadOnlySession(): Promise<DeskSessionItem> {
    return this.request<DeskSessionItem>("/sessions", "POST", {
      caller: "vanta-prime-console",
      scopes: { "desk.screen.observe": "allow" },
      ttl_seconds: 300,
    });
  }

  revokeSession(sessionId: string): Promise<{ revoked: boolean; session_id: string }> {
    return this.request<{ revoked: boolean; session_id: string }>(
      `/sessions/${encodeURIComponent(sessionId)}/revoke`,
      "POST",
      {}
    );
  }

  observe(sessionId?: string): Promise<DeskObserveResponse> {
    return this.request<DeskObserveResponse>(
      "/observe",
      "POST",
      sessionId ? { session_id: sessionId } : {}
    );
  }

  listApprovals(includeResolved = false): Promise<DeskApprovalsResponse> {
    return this.request<DeskApprovalsResponse>(
      includeResolved ? "/approvals?include_resolved=1" : "/approvals",
      "GET"
    );
  }

  decideApproval(
    approvalId: string,
    decision: "approve" | "deny"
  ): Promise<{ approval_card: DeskApprovalItem }> {
    return this.request<{ approval_card: DeskApprovalItem }>(
      `/approvals/${encodeURIComponent(approvalId)}/decide`,
      "POST",
      {
        decision,
        approver: "operator-console",
        execute: decision === "approve",
      }
    );
  }

  verifyAudit(): Promise<DeskAuditVerifyResponse> {
    return this.request<DeskAuditVerifyResponse>("/audit/verify", "GET");
  }
}
