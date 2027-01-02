import type { IncomingMessage } from "node:http";
import {
  DeskClient,
  DeskClientError,
  type DeskConfigState,
  type DeskScopeState,
} from "./deskClient.js";

const MAX_BODY_BYTES = 256 * 1024;

async function readJsonBody(
  req: IncomingMessage
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new DeskClientError("Request body exceeds 256KB.", {
        code: "PAYLOAD_TOO_LARGE",
        status: 413,
      });
    }
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new DeskClientError("Request body must be a JSON object.", {
        code: "BAD_REQUEST",
        status: 400,
      });
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof DeskClientError) throw err;
    throw new DeskClientError("Request body must be valid JSON.", {
      code: "BAD_REQUEST",
      status: 400,
    });
  }
}

export interface DeskServiceHandle {
  state: DeskConfigState;
  client: DeskClient | null;
  /** Throws while Integrity Lockdown is active. */
  assertIntegrity?: () => void;
}

function assertNotLockedDown(service: DeskServiceHandle): void {
  try {
    service.assertIntegrity?.();
  } catch (err) {
    const message = err instanceof Error ? err.message : "INTEGRITY_LOCKDOWN";
    throw new DeskClientError(message, { code: "INTEGRITY_LOCKDOWN", status: 423 });
  }
}

export async function handleDeskHttp(
  req: IncomingMessage,
  service: DeskServiceHandle,
  reply: (status: number, body: object) => void
): Promise<void> {
  const rawUrl = req.url ?? "/api/desk";
  const [pathname, queryString] = rawUrl.slice("/api/desk".length).split("?");
  const method = (req.method ?? "GET").toUpperCase();

  // Re-check after the body arrives: lockdown may begin while it streams.
  const readMutationBody = async (): Promise<Record<string, unknown>> => {
    const body = await readJsonBody(req);
    assertNotLockedDown(service);
    return body;
  };

  try {
    // Every non-GET route mutates Desk state, including POST /observe.
    if (method !== "GET") assertNotLockedDown(service);

    if (pathname === "/status" && method === "GET") {
      if (!service.state.configured) {
        return reply(200, {
          configured: false,
          healthy: false,
        });
      }
      if (!service.client) {
        return reply(200, {
          configured: true,
          healthy: false,
          error:
            service.state.config === null
              ? service.state.error
              : "Vanta Desk client is not initialized.",
        });
      }
      try {
        const [health, doctor] = await Promise.all([
          service.client.healthz(),
          service.client.doctor(),
        ]);
        return reply(200, {
          configured: true,
          healthy: health.status === "ok",
          protocol: health.protocol,
          doctor,
        });
      } catch (err) {
        return reply(200, {
          configured: true,
          healthy: false,
          error:
            err instanceof Error
              ? err.message
              : "Failed to query Vanta Desk gateway.",
        });
      }
    }

    if (!service.state.configured || !service.client) {
      return reply(503, {
        error:
          service.state.configured && service.state.config === null
            ? service.state.error
            : "Vanta Desk is not configured. Set VANTA_DESK_URL and VANTA_DESK_GATEWAY_TOKEN.",
      });
    }

    const client = service.client;

    if (pathname === "/sessions" && method === "GET") {
      const result = await client.listSessions();
      return reply(200, result);
    }

    if (pathname === "/sessions" && method === "POST") {
      const body = await readMutationBody();
      const caller =
        typeof body.caller === "string" && body.caller.trim()
          ? body.caller.trim()
          : "vanta-prime-ui";
      const ttl =
        typeof body.ttl_seconds === "number" &&
        Number.isFinite(body.ttl_seconds) &&
        body.ttl_seconds > 0
          ? Math.floor(body.ttl_seconds)
          : 300;
      let scopes: Record<string, DeskScopeState> | undefined;
      if (body.scopes !== undefined) {
        if (
          !body.scopes ||
          typeof body.scopes !== "object" ||
          Array.isArray(body.scopes)
        ) {
          return reply(400, { error: "scopes must be an object." });
        }
        scopes = {};
        for (const [k, v] of Object.entries(
          body.scopes as Record<string, unknown>
        )) {
          if (v !== "off" && v !== "allow" && v !== "ask") {
            return reply(400, {
              error: `Invalid scope state for '${k}'. Expected 'off', 'allow', or 'ask'.`,
            });
          }
          scopes[k] = v;
        }
      }
      const created = await client.createSession({
        caller,
        scopes: scopes ?? { "desk.screen.observe": "allow" },
        ttl_seconds: ttl,
      });
      return reply(201, created);
    }

    const revokeMatch = /^\/sessions\/([^/]+)\/revoke$/.exec(pathname);
    if (revokeMatch && method === "POST") {
      const sessionId = decodeURIComponent(revokeMatch[1]);
      if (!sessionId) {
        return reply(400, { error: "Missing session id." });
      }
      const result = await client.revokeSession(sessionId);
      return reply(200, result);
    }

    if (pathname === "/observe" && method === "POST") {
      const body = await readMutationBody();
      const explicitSessionId =
        typeof body.session_id === "string" && body.session_id.trim()
          ? body.session_id.trim()
          : undefined;
      const keepSession = body.keep_session === true;

      let sessionId = explicitSessionId;
      let createdEphemeral = false;
      if (!sessionId) {
        const created = await client.createSession({
          caller: "vanta-prime-ui-observe",
          scopes: { "desk.screen.observe": "allow" },
          ttl_seconds: 60,
        });
        sessionId = created.session_id;
        createdEphemeral = !keepSession;
      }

      let obs;
      try {
        obs = await client.observe(sessionId);
      } finally {
        if (createdEphemeral && sessionId) {
          await client.revokeSession(sessionId).catch(() => {
            // best-effort cleanup of ephemeral observe session
          });
        }
      }
      const focusedWindow =
        obs.windows?.find((w) => w.window_id === obs.focused_window_id) ??
        null;
      const mediaType = obs.frame?.media_type ?? "image/png";
      const imageDataUrl = obs.frame?.data_base64
        ? `data:${mediaType};base64,${obs.frame.data_base64}`
        : null;
      return reply(200, {
        observation_id: obs.observation_id,
        session_id: obs.session_id,
        plane: obs.plane,
        captured_at: obs.captured_at,
        coordinate_space: obs.coordinate_space,
        scale_factor: obs.scale_factor ?? 1,
        displays: obs.displays ?? [],
        focused_window_id: obs.focused_window_id ?? null,
        focused_window: focusedWindow,
        windows: obs.windows ?? [],
        screen_hash: obs.screen_hash,
        sensitive_state: obs.sensitive_state ?? null,
        frame_width: obs.frame?.width ?? null,
        frame_height: obs.frame?.height ?? null,
        redactions_count: obs.frame?.redactions?.length ?? 0,
        image_data_url: imageDataUrl,
      });
    }

    if (pathname === "/approvals" && method === "GET") {
      const qs = new URLSearchParams(queryString ?? "");
      const includeResolved =
        qs.get("include_resolved") === "1" ||
        qs.get("include_resolved") === "true";
      const sessionId = qs.get("session_id") ?? undefined;
      const result = await client.listApprovals({
        include_resolved: includeResolved,
        ...(sessionId ? { session_id: sessionId } : {}),
      });
      return reply(200, result);
    }

    const decideMatch = /^\/approvals\/([^/]+)\/decide$/.exec(pathname);
    if (decideMatch && method === "POST") {
      const approvalId = decodeURIComponent(decideMatch[1]);
      const body = await readMutationBody();
      const decision = body.decision;
      if (decision !== "approve" && decision !== "deny") {
        return reply(400, {
          error: "decision must be 'approve' or 'deny'.",
        });
      }
      const approver =
        typeof body.approver === "string" && body.approver.trim()
          ? body.approver.trim()
          : "vanta-prime-operator";
      const execute =
        typeof body.execute === "boolean" ? body.execute : decision === "approve";
      const reason =
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim()
          : undefined;
      const result = await client.decideApproval({
        approval_id: approvalId,
        decision,
        approver,
        execute,
        reason,
      });
      return reply(200, result);
    }

    if (pathname === "/audit/verify" && method === "GET") {
      const result = await client.verifyAudit();
      return reply(200, result);
    }

    return reply(404, { error: "Unknown Vanta Desk API route." });
  } catch (err) {
    if (err instanceof DeskClientError) {
      if (err.code === "INTEGRITY_LOCKDOWN") {
        return reply(423, { error: err.message, code: "INTEGRITY_LOCKDOWN" });
      }
      const status =
        err.status && err.status >= 400 && err.status < 600
          ? err.status
          : err.code === "DESK_UNREACHABLE"
            ? 502
            : 502;
      return reply(status, {
        error: err.message,
        ...(err.deskCode ? { desk_code: err.deskCode } : {}),
      });
    }
    return reply(500, { error: "Vanta Desk proxy request failed." });
  }
}
