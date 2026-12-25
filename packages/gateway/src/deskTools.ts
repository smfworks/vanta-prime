import type { AgentRuntime } from "@vanta-prime/runtime";
import {
  DeskClient,
  summarizeObservationForLlm,
  type DeskScopeState,
} from "./deskClient.js";

function pass() {
  return { passed: true as const };
}

function fail(reason: string) {
  return { passed: false as const, reason };
}

export function registerDeskTools(
  runtime: AgentRuntime,
  deskClient: DeskClient | null
): void {
  if (!deskClient) {
    return;
  }

  runtime.registerTool({
    name: "desk_doctor",
    description:
      "Check Vanta Desk gateway readiness, host OS/arch, active adapter, active sessions, and pending approvals.",
    parameters: {
      type: "object",
      properties: {},
    },
    verify() {
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.length > 0
        ? pass()
        : fail("desk_doctor returned empty output.");
    },
    async execute() {
      const doc = await deskClient.doctor();
      return JSON.stringify(doc);
    },
  });

  runtime.registerTool({
    name: "desk_session_list",
    description:
      "List active Vanta Desk sessions tracked by Vanta Prime and active session count from desk.doctor.",
    parameters: {
      type: "object",
      properties: {},
    },
    verify() {
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.length > 0
        ? pass()
        : fail("desk_session_list returned empty output.");
    },
    async execute() {
      const result = await deskClient.listSessions();
      return JSON.stringify(result);
    },
  });

  runtime.registerTool({
    name: "desk_session_create",
    description:
      "Create a revocable capability-scoped Vanta Desk session (deny-by-default; pass scopes map like { 'desk.screen.observe': 'allow' }).",
    parameters: {
      type: "object",
      properties: {
        caller: {
          type: "string",
          description: "Optional caller identifier for audit logs.",
        },
        scopes: {
          type: "object",
          description:
            "Capability scope map with values 'off', 'allow', or 'ask'.",
        },
        ttl_seconds: {
          type: "number",
          description: "Session lifetime in seconds (default 300).",
        },
      },
    },
    verify(args) {
      if (args.caller !== undefined && typeof args.caller !== "string") {
        return fail("Argument 'caller' must be a string.");
      }
      if (
        args.ttl_seconds !== undefined &&
        (typeof args.ttl_seconds !== "number" ||
          !Number.isFinite(args.ttl_seconds) ||
          args.ttl_seconds <= 0)
      ) {
        return fail("Argument 'ttl_seconds' must be a positive number.");
      }
      if (args.scopes !== undefined) {
        if (
          !args.scopes ||
          typeof args.scopes !== "object" ||
          Array.isArray(args.scopes)
        ) {
          return fail("Argument 'scopes' must be an object.");
        }
        for (const [k, v] of Object.entries(
          args.scopes as Record<string, unknown>
        )) {
          if (v !== "off" && v !== "allow" && v !== "ask") {
            return fail(
              `Scope '${k}' must be 'off', 'allow', or 'ask'.`
            );
          }
        }
      }
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.includes("session_id")
        ? pass()
        : fail("desk_session_create did not return a session_id.");
    },
    async execute(args, ctx) {
      const created = await deskClient.createSession({
        caller:
          typeof args.caller === "string" && args.caller.trim()
            ? args.caller.trim()
            : `agent:${ctx.agentId}`,
        scopes: args.scopes as Record<string, DeskScopeState> | undefined,
        ttl_seconds:
          typeof args.ttl_seconds === "number"
            ? Math.floor(args.ttl_seconds)
            : 300,
      });
      return JSON.stringify(created);
    },
  });

  runtime.registerTool({
    name: "desk_session_revoke",
    description:
      "Immediately revoke a Vanta Desk session and cancel any pending Approval Cards for that session.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The Vanta Desk session_id to revoke.",
        },
      },
      required: ["session_id"],
    },
    verify(args) {
      if (typeof args.session_id !== "string" || !args.session_id.trim()) {
        return fail("Argument 'session_id' must be a non-empty string.");
      }
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.length > 0
        ? pass()
        : fail("desk_session_revoke returned empty output.");
    },
    async execute(args) {
      const result = await deskClient.revokeSession(
        (args.session_id as string).trim()
      );
      return JSON.stringify(result);
    },
  });

  runtime.registerTool({
    name: "desk_observe",
    description:
      "Capture a read-only observation from Vanta Desk and return structured display, focused window, sensitivity, redaction, and image hash metadata without dumping raw megabytes of base64 into context.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description:
            "Optional existing session_id with desk.screen.observe allowed. If omitted, creates and revokes a temporary read-only session.",
        },
        include_image_base64: {
          type: "boolean",
          description:
            "Optional; if true, includes inline frame base64 only when <= 64 KB.",
        },
      },
    },
    verify(args) {
      if (
        args.session_id !== undefined &&
        (typeof args.session_id !== "string" || !args.session_id.trim())
      ) {
        return fail("Argument 'session_id' must be a non-empty string.");
      }
      if (
        args.include_image_base64 !== undefined &&
        typeof args.include_image_base64 !== "boolean"
      ) {
        return fail("Argument 'include_image_base64' must be a boolean.");
      }
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.includes("observation_id")
        ? pass()
        : fail("desk_observe did not return an observation_id.");
    },
    async execute(args, ctx) {
      let sessionId =
        typeof args.session_id === "string" && args.session_id.trim()
          ? args.session_id.trim()
          : undefined;
      let ephemeral = false;
      if (!sessionId) {
        const created = await deskClient.createSession({
          caller: `agent:${ctx.agentId}:observe`,
          scopes: { "desk.screen.observe": "allow" },
          ttl_seconds: 60,
        });
        sessionId = created.session_id;
        ephemeral = true;
      }
      try {
        const obs = await deskClient.observe(sessionId);
        return JSON.stringify(
          summarizeObservationForLlm(obs, {
            includeImageBase64: args.include_image_base64 === true,
          })
        );
      } finally {
        if (ephemeral && sessionId) {
          await deskClient.revokeSession(sessionId).catch(() => {});
        }
      }
    },
  });

  runtime.registerTool({
    name: "desk_act",
    description:
      "Execute a policy-gated action via Vanta Desk. Honors Vanta Desk's approval gate and returns approval_id when awaiting human approval.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Active Vanta Desk session_id.",
        },
        plane: {
          type: "string",
          description: "Action plane, e.g. 'computer' or 'browser'.",
        },
        action_type: {
          type: "string",
          description: "Action type, e.g. 'pointer.click', 'keyboard.type'.",
        },
        observation_id: {
          type: "string",
          description: "Optional observation_id grounding this action.",
        },
        target: {
          type: "object",
          description: "Optional action target object.",
        },
        args: {
          type: "object",
          description: "Optional action arguments object.",
        },
        reason: {
          type: "string",
          description: "Optional human-readable reason for audit/approval.",
        },
      },
      required: ["session_id", "plane", "action_type"],
    },
    verify(args) {
      if (typeof args.session_id !== "string" || !args.session_id.trim()) {
        return fail("Argument 'session_id' must be a non-empty string.");
      }
      if (typeof args.plane !== "string" || !args.plane.trim()) {
        return fail("Argument 'plane' must be a non-empty string.");
      }
      if (typeof args.action_type !== "string" || !args.action_type.trim()) {
        return fail("Argument 'action_type' must be a non-empty string.");
      }
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.length > 0
        ? pass()
        : fail("desk_act returned empty output.");
    },
    async execute(args) {
      const response = await deskClient.act({
        session_id: (args.session_id as string).trim(),
        plane: (args.plane as string).trim(),
        action_type: (args.action_type as string).trim(),
        observation_id:
          typeof args.observation_id === "string"
            ? args.observation_id
            : undefined,
        target:
          args.target && typeof args.target === "object"
            ? (args.target as Record<string, unknown>)
            : undefined,
        args:
          args.args && typeof args.args === "object"
            ? (args.args as Record<string, unknown>)
            : undefined,
        reason: typeof args.reason === "string" ? args.reason : undefined,
      });

      const state = response.result?.state ?? response.state ?? "unknown";
      const approvalId =
        response.approval_card?.approval_id ??
        response.result?.approval_id ??
        response.approval_id;

      if (state === "awaiting_approval" || approvalId) {
        return JSON.stringify({
          state: "awaiting_approval",
          approval_id: approvalId ?? null,
          approval_card: response.approval_card ?? null,
          result: response.result ?? null,
        });
      }
      return JSON.stringify(response);
    },
  });

  runtime.registerTool({
    name: "desk_approvals_list",
    description:
      "List pending (or resolved) Vanta Desk HITL Approval Cards.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Optional session_id filter.",
        },
        include_resolved: {
          type: "boolean",
          description: "Include approved/denied/expired cards (default false).",
        },
      },
    },
    verify(args) {
      if (
        args.session_id !== undefined &&
        typeof args.session_id !== "string"
      ) {
        return fail("Argument 'session_id' must be a string.");
      }
      if (
        args.include_resolved !== undefined &&
        typeof args.include_resolved !== "boolean"
      ) {
        return fail("Argument 'include_resolved' must be a boolean.");
      }
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.includes("approvals")
        ? pass()
        : fail("desk_approvals_list did not return an approvals list.");
    },
    async execute(args) {
      const result = await deskClient.listApprovals({
        session_id:
          typeof args.session_id === "string" ? args.session_id : undefined,
        include_resolved: args.include_resolved === true,
      });
      return JSON.stringify(result);
    },
  });

  runtime.registerTool({
    name: "desk_approval_decide",
    description:
      "Approve or deny a pending Vanta Desk Approval Card (calls desk.approvals.resolve).",
    parameters: {
      type: "object",
      properties: {
        approval_id: {
          type: "string",
          description: "Approval Card ID to resolve.",
        },
        decision: {
          type: "string",
          enum: ["approve", "deny"],
          description: "Decision: 'approve' or 'deny'.",
        },
        execute: {
          type: "boolean",
          description:
            "Whether to execute the approved action immediately (default true on approve).",
        },
        reason: {
          type: "string",
          description: "Optional decision reason.",
        },
      },
      required: ["approval_id", "decision"],
    },
    verify(args) {
      if (typeof args.approval_id !== "string" || !args.approval_id.trim()) {
        return fail("Argument 'approval_id' must be a non-empty string.");
      }
      if (args.decision !== "approve" && args.decision !== "deny") {
        return fail("Argument 'decision' must be 'approve' or 'deny'.");
      }
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.includes("approval_card")
        ? pass()
        : fail("desk_approval_decide did not return an approval_card.");
    },
    async execute(args, ctx) {
      const decision = args.decision as "approve" | "deny";
      const result = await deskClient.decideApproval({
        approval_id: (args.approval_id as string).trim(),
        decision,
        approver: `agent:${ctx.agentId}`,
        execute:
          typeof args.execute === "boolean"
            ? args.execute
            : decision === "approve",
        reason: typeof args.reason === "string" ? args.reason : undefined,
      });
      return JSON.stringify(result);
    },
  });

  runtime.registerTool({
    name: "desk_audit_verify",
    description:
      "Verify Vanta Desk's SQLite WAL SHA-256 audit chain integrity.",
    parameters: {
      type: "object",
      properties: {},
    },
    verify() {
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.includes("valid")
        ? pass()
        : fail("desk_audit_verify did not return a validity result.");
    },
    async execute() {
      const result = await deskClient.verifyAudit();
      return JSON.stringify(result);
    },
  });
}
