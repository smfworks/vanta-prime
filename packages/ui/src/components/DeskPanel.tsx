import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DeskApiClient,
  type DeskApprovalItem,
  type DeskAuditVerifyResponse,
  type DeskObserveResponse,
  type DeskSessionItem,
  type DeskStatusResponse,
} from "../deskClient.js";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  StatCard,
  Timestamp,
} from "./primitives.js";

function isSensitiveActive(
  sensitive: Record<string, unknown> | string | null | undefined
): boolean {
  if (!sensitive) return false;
  if (typeof sensitive === "string") {
    return sensitive.toLowerCase() !== "none" && sensitive.toLowerCase() !== "clear";
  }
  return Boolean(sensitive.active || sensitive.redacted);
}

export function DeskPanel({
  gateway,
  token,
}: {
  gateway: string;
  token: string;
}) {
  const client = useMemo(() => new DeskApiClient(gateway, token), [gateway, token]);

  const [status, setStatus] = useState<DeskStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [observation, setObservation] = useState<DeskObserveResponse | null>(null);
  const [observing, setObserving] = useState(false);
  const [observeError, setObserveError] = useState<string | null>(null);

  const [sessions, setSessions] = useState<DeskSessionItem[]>([]);
  const [sessionsActive, setSessionsActive] = useState<number | null>(null);
  const [sessionsBusy, setSessionsBusy] = useState(false);

  const [approvals, setApprovals] = useState<DeskApprovalItem[]>([]);
  const [decidingId, setDecidingId] = useState<string | null>(null);

  const [audit, setAudit] = useState<DeskAuditVerifyResponse | null>(null);
  const [verifyingAudit, setVerifyingAudit] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);

  const loadConnectedDetails = useCallback(async () => {
    const [sessRes, apprRes, auditRes] = await Promise.allSettled([
      client.listSessions(),
      client.listApprovals(false),
      client.verifyAudit(),
    ]);
    if (sessRes.status === "fulfilled") {
      setSessions(sessRes.value.sessions ?? []);
      setSessionsActive(
        typeof sessRes.value.sessions_active === "number"
          ? sessRes.value.sessions_active
          : null
      );
    }
    if (apprRes.status === "fulfilled") {
      setApprovals(apprRes.value.approvals ?? []);
    }
    if (auditRes.status === "fulfilled") {
      setAudit(auditRes.value);
    }
  }, [client]);

  const refreshStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    setActionError(null);
    try {
      const next = await client.getStatus();
      setStatus(next);
      if (next.configured && next.healthy) {
        await loadConnectedDetails();
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Failed to load Desk status.");
    } finally {
      setStatusLoading(false);
    }
  }, [client, loadConnectedDetails]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const handleObserve = async () => {
    setObserving(true);
    setObserveError(null);
    try {
      const obs = await client.observe();
      setObservation(obs);
      await loadConnectedDetails();
    } catch (err) {
      setObserveError(err instanceof Error ? err.message : "Observation failed.");
    } finally {
      setObserving(false);
    }
  };

  const handleCreateSession = async () => {
    setSessionsBusy(true);
    setActionError(null);
    try {
      await client.createReadOnlySession();
      await refreshStatus();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to create session.");
    } finally {
      setSessionsBusy(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setSessionsBusy(true);
    setActionError(null);
    try {
      await client.revokeSession(sessionId);
      await refreshStatus();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to revoke session.");
    } finally {
      setSessionsBusy(false);
    }
  };

  const handleDecideApproval = async (
    approvalId: string,
    decision: "approve" | "deny"
  ) => {
    setDecidingId(approvalId);
    setActionError(null);
    try {
      await client.decideApproval(approvalId, decision);
      await refreshStatus();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to resolve approval.");
    } finally {
      setDecidingId(null);
    }
  };

  const handleVerifyAudit = async () => {
    setVerifyingAudit(true);
    setActionError(null);
    try {
      const result = await client.verifyAudit();
      setAudit(result);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to verify audit chain.");
    } finally {
      setVerifyingAudit(false);
    }
  };

  if (statusLoading && !status) {
    return (
      <Card
        id="desk-loading"
        title="Vanta Desk"
        description="Checking loopback desktop gateway status..."
      >
        <p className="text-sm text-vp-muted">Loading Vanta Desk status…</p>
      </Card>
    );
  }

  if (statusError) {
    return (
      <ErrorState
        title="Couldn't load Vanta Desk status"
        detail={statusError}
        onRetry={() => void refreshStatus()}
      />
    );
  }

  if (!status?.configured) {
    return (
      <Card
        id="desk-unconfigured"
        title="Vanta Desk"
        description="Pair this gateway with a local Vanta Desk loopback daemon for read-only observation, capability-scoped sessions, and HITL desktop approvals."
        actions={
          <Button size="sm" onClick={() => void refreshStatus()}>
            Refresh
          </Button>
        }
      >
        <div className="space-y-4 text-sm text-vp-text" data-desk-state="unconfigured">
          <p className="text-vp-muted">
            Vanta Desk is not configured on this gateway. Set the following environment
            variables on the Vanta Prime gateway process and restart:
          </p>
          <pre className="overflow-x-auto rounded-[10px] border border-vp-border bg-vp-fill p-3 font-mono text-xs text-vp-text">
            {
              "VANTA_DESK_URL=http://127.0.0.1:18790\nVANTA_DESK_GATEWAY_TOKEN=<your-vanta-desk-bearer-token>"
            }
          </pre>
          <p className="text-xs text-vp-muted">
            Loopback hosts (<code>127.0.0.1</code>, <code>localhost</code>,{" "}
            <code>::1</code>) are enforced by default. The gateway bearer token stays
            on the backend and is never sent to the browser.
          </p>
        </div>
      </Card>
    );
  }

  if (!status.healthy || !status.doctor) {
    return (
      <Card
        id="desk-unhealthy"
        title="Vanta Desk"
        description="Configured, but the loopback gateway is currently unreachable or unhealthy."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="danger">Unreachable</Badge>
            <Button size="sm" onClick={() => void refreshStatus()}>
              Retry
            </Button>
          </div>
        }
      >
        <ErrorState
          title="Vanta Desk gateway check failed"
          detail={status.error ?? "Unable to reach Vanta Desk /healthz or desk.doctor."}
          onRetry={() => void refreshStatus()}
        />
      </Card>
    );
  }

  const doc = status.doctor;
  const primaryDisplay =
    observation?.displays.find((d) => d.primary) ?? observation?.displays[0] ?? null;
  const sensitive = isSensitiveActive(observation?.sensitive_state);

  return (
    <div className="space-y-4" data-desk-state="connected">
      {actionError ? (
        <ErrorState
          title="Desk action failed"
          detail={actionError}
          onRetry={() => setActionError(null)}
        />
      ) : null}

      <Card
        id="desk-status"
        title="Vanta Desk"
        description={`Protocol ${doc.protocol} · v${doc.version} · ${doc.os}/${doc.arch}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={doc.readiness === "ready" ? "success" : "attention"}>
              {doc.readiness}
            </Badge>
            <Badge tone="active">{doc.adapter}</Badge>
            <Button
              size="sm"
              onClick={() => void refreshStatus()}
              disabled={statusLoading}
            >
              Refresh
            </Button>
          </div>
        }
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            label="Active sessions"
            value={String(sessionsActive ?? doc.sessions_active)}
            tone="electric"
          />
          <StatCard
            label="Pending approvals"
            value={String(approvals.length)}
            tone={approvals.length > 0 ? "electric" : "muted"}
          />
          <StatCard
            label="Verified audit events"
            value={audit ? String(audit.verified_count) : "—"}
            tone={audit?.valid ? "verified" : "muted"}
          />
        </div>
      </Card>

      <Card
        id="desk-observe"
        title="Live Read-Only Observation"
        description="Captures a redacted snapshot through Vanta Desk without injecting desktop input."
        actions={
          <Button
            variant="primary"
            size="sm"
            onClick={() => void handleObserve()}
            disabled={observing}
          >
            {observing ? "Capturing…" : "Refresh Capture"}
          </Button>
        }
      >
        {observeError ? (
          <ErrorState
            title="Capture failed"
            detail={observeError}
            onRetry={() => void handleObserve()}
          />
        ) : observation ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={sensitive ? "attention" : "success"}>
                {sensitive ? "Sensitive / Redacted" : "Clear"}
              </Badge>
              {observation.redactions_count > 0 ? (
                <Badge tone="attention">
                  {observation.redactions_count} redaction
                  {observation.redactions_count === 1 ? "" : "s"}
                </Badge>
              ) : null}
              {primaryDisplay ? (
                <Badge tone="neutral">
                  {primaryDisplay.width}×{primaryDisplay.height} @{" "}
                  {observation.scale_factor}x
                </Badge>
              ) : null}
              {observation.focused_window ? (
                <Badge tone="neutral">
                  Focus: {observation.focused_window.app_id}
                  {observation.focused_window.title
                    ? ` — ${observation.focused_window.title}`
                    : ""}
                </Badge>
              ) : (
                <Badge tone="neutral">No focused window reported</Badge>
              )}
            </div>

            {observation.image_data_url ? (
              <div className="overflow-hidden rounded-[10px] border border-vp-border bg-vp-fill">
                <img
                  src={observation.image_data_url}
                  alt="Vanta Desk read-only capture"
                  className="block max-h-[420px] w-full object-contain"
                />
              </div>
            ) : (
              <p className="text-xs text-vp-muted">
                Observation captured without inline image bytes.
              </p>
            )}

            <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-[10rem_1fr]">
              <dt className="text-vp-muted">Observation ID</dt>
              <dd className="break-all font-mono">{observation.observation_id}</dd>
              <dt className="text-vp-muted">Screen hash</dt>
              <dd className="break-all font-mono">{observation.screen_hash}</dd>
              <dt className="text-vp-muted">Captured at</dt>
              <dd>
                <Timestamp value={observation.captured_at} />
              </dd>
            </dl>
          </div>
        ) : (
          <EmptyState title="No capture yet">
            Click Refresh Capture to request a read-only desktop observation.
          </EmptyState>
        )}
      </Card>

      <Card
        id="desk-approvals"
        title="Pending Approvals"
        description="Human-in-the-loop Approval Cards raised by policy-gated desktop actions."
        actions={
          <Badge tone={approvals.length > 0 ? "attention" : "neutral"}>
            {approvals.length} pending
          </Badge>
        }
      >
        {approvals.length === 0 ? (
          <EmptyState title="No pending approvals">
            Actions requiring human approval will appear here.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-vp-border">
            {approvals.map((card) => (
              <li
                key={card.approval_id}
                className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-vp-text">
                      {card.action_type}
                    </span>
                    <Badge tone="attention">{card.scope}</Badge>
                    <Badge tone="neutral">{card.plane}</Badge>
                  </div>
                  <p className="text-sm text-vp-text">{card.summary}</p>
                  <p className="font-mono text-xs text-vp-muted">
                    {card.approval_id} · session {card.session_id}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={decidingId === card.approval_id}
                    onClick={() => void handleDecideApproval(card.approval_id, "approve")}
                  >
                    Approve
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={decidingId === card.approval_id}
                    onClick={() => void handleDecideApproval(card.approval_id, "deny")}
                  >
                    Deny
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card
        id="desk-sessions"
        title="Active Sessions"
        description="Capability-scoped Vanta Desk sessions tracked by this gateway."
        actions={
          <Button
            size="sm"
            onClick={() => void handleCreateSession()}
            disabled={sessionsBusy}
          >
            New read-only session
          </Button>
        }
      >
        {sessions.length === 0 ? (
          <EmptyState title="No tracked sessions">
            {sessionsActive && sessionsActive > 0
              ? `${sessionsActive} active session(s) exist on Vanta Desk outside this console.`
              : "Create a read-only session or trigger an agent observation."}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-vp-border">
            {sessions.map((session) => (
              <li
                key={session.session_id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-vp-text">
                      {session.session_id}
                    </span>
                    <Badge tone="neutral">{session.caller}</Badge>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(session.scopes).map(([scope, state]) => (
                      <Badge
                        key={scope}
                        tone={
                          state === "allow"
                            ? "success"
                            : state === "ask"
                              ? "attention"
                              : "neutral"
                        }
                      >
                        {scope}: {state}
                      </Badge>
                    ))}
                  </div>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={sessionsBusy}
                  onClick={() => void handleRevokeSession(session.session_id)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card
        id="desk-audit"
        title="Audit Chain Integrity"
        description="SQLite WAL SHA-256 hash chain verification on Vanta Desk."
        actions={
          <div className="flex items-center gap-2">
            {audit ? (
              <Badge tone={audit.valid ? "success" : "danger"}>
                {audit.valid ? "Verified" : "Integrity failed"}
              </Badge>
            ) : null}
            <Button
              size="sm"
              onClick={() => void handleVerifyAudit()}
              disabled={verifyingAudit}
            >
              {verifyingAudit ? "Verifying…" : "Verify Chain"}
            </Button>
          </div>
        }
      >
        {audit ? (
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[12rem_1fr]">
            <dt className="text-vp-muted">Chain status</dt>
            <dd>{audit.valid ? "Valid" : "Invalid"}</dd>
            <dt className="text-vp-muted">Verified events</dt>
            <dd className="tabular-nums">{audit.verified_count}</dd>
          </dl>
        ) : (
          <p className="text-sm text-vp-muted">
            Click Verify Chain to inspect Vanta Desk's audit log integrity.
          </p>
        )}
      </Card>
    </div>
  );
}
