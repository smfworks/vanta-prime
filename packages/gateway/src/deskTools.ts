import type { CapabilityKey } from "@vanta-prime/policy";
import {
  isWriteClassTool,
  type AgentRuntime,
  type RegisteredTool,
  type ToolExecutionContext,
} from "@vanta-prime/runtime";
import {
  DeskClient,
  DeskClientError,
  summarizeObservationForLlm,
  type DeskScopeState,
} from "./deskClient.js";

const OBSERVE: CapabilityKey = "desk.observe";
const CONTROL: CapabilityKey = "desk.control";

const OBSERVE_SCOPE = "desk.screen.observe";
/** Terminal, file, clipboard, browser, and sandbox scopes are never granted to agents. */
const CONTROL_SCOPES = [
  "desk.input.pointer",
  "desk.input.keyboard",
  "desk.window.manage",
] as const;

/** Arguments only the gateway may decide. */
const SERVER_OWNED_ARGS = ["scopes", "caller", "approval_token"] as const;

const DEFAULT_TTL_SECONDS = 300;
const MAX_TTL_SECONDS = 3600;

function pass() {
  return { passed: true as const };
}

function fail(reason: string) {
  return { passed: false as const, reason };
}

function serverOwnedArgError(args: Record<string, unknown>): string | undefined {
  const key = SERVER_OWNED_ARGS.find((name) => Object.hasOwn(args ?? {}, name));
  return key
    ? `Argument '${key}' is not accepted: Vanta Desk authority is derived server-side.`
    : undefined;
}

function denied(message: string): DeskClientError {
  return new DeskClientError(message, { code: "DESK_DENIED", status: 403 });
}

function ownerOf(ctx: ToolExecutionContext): string {
  if (typeof ctx.agentId !== "string" || !ctx.agentId) {
    throw denied("DESK_DENIED: an agent identity is required.");
  }
  // A relayed turn acts for another agent and gets its own sessions.
  return JSON.stringify([ctx.agentId, ctx.agentContext?.relay?.senderOrigin ?? null]);
}

function callerOf(ctx: ToolExecutionContext): string {
  const relay = ctx.agentContext?.relay?.senderOrigin;
  return relay ? `agent:${ctx.agentId}:relay:${relay}` : `agent:${ctx.agentId}`;
}

/**
 * Registers the model-facing Vanta Desk tools. Approval decisions are
 * deliberately absent: only an operator resolves Approval Cards.
 */
export function registerDeskTools(
  runtime: AgentRuntime,
  deskClient: DeskClient | null
): void {
  if (!deskClient) {
    return;
  }

  const granted = (ctx: ToolExecutionContext, capability: CapabilityKey) =>
    runtime.getEffectiveCapability(ctx, capability) !== "deny";

  const deriveScopes = (
    ctx: ToolExecutionContext
  ): Record<string, DeskScopeState> => {
    const scopes: Record<string, DeskScopeState> = {};
    // Vanta Desk only observes in "allow"; each call is gated by Vanta policy.
    if (granted(ctx, OBSERVE)) scopes[OBSERVE_SCOPE] = "allow";
    // Agent actions always wait for a human decision on an Approval Card.
    if (granted(ctx, CONTROL)) {
      for (const scope of CONTROL_SCOPES) scopes[scope] = "ask";
    }
    return scopes;
  };

  const register = (
    tool: Omit<RegisteredTool, "verify"> & {
      requiredCapability: CapabilityKey;
      verify: (args: Record<string, unknown>) => ReturnType<typeof pass> | ReturnType<typeof fail>;
    },
    opts: { anyDeskCapability?: boolean } = {}
  ): void => {
    const accepted = opts.anyDeskCapability
      ? [CONTROL, OBSERVE]
      : [tool.requiredCapability];
    runtime.registerTool({
      ...tool,
      verify(args) {
        const error = serverOwnedArgError(args);
        return error ? fail(error) : tool.verify(args);
      },
      async execute(args, ctx) {
        const error = serverOwnedArgError(args);
        if (error) throw denied(error);
        ownerOf(ctx);
        // Re-check live grants: they may change while an approval is pending.
        if (!accepted.some((capability) => granted(ctx, capability))) {
          throw denied(
            `DESK_DENIED: capability '${tool.requiredCapability}' is not granted to this agent.`
          );
        }
        if (isWriteClassTool(tool.name)) {
          await runtime.assertWriteIntegrity(ctx.sessionId, tool.name);
        }
        const check = tool.verify(args);
        if (!check.passed) throw new Error(check.reason);
        return tool.execute(args, ctx);
      },
    });
  };

  register({
    name: "desk_doctor",
    requiredCapability: OBSERVE,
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

  register({
    name: "desk_session_list",
    requiredCapability: CONTROL,
    description:
      "List active Vanta Desk sessions owned by this agent.",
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
    async execute(_args, ctx) {
      const result = await deskClient.listOwnedSessions(ownerOf(ctx));
      return JSON.stringify(result);
    },
  }, { anyDeskCapability: true });

  register({
    name: "desk_session_create",
    requiredCapability: CONTROL,
    description:
      "Create a revocable Vanta Desk session owned by this agent. Scopes and caller are derived server-side from the agent's granted capabilities.",
    parameters: {
      type: "object",
      properties: {
        ttl_seconds: {
          type: "number",
          description: `Session lifetime in seconds (default ${DEFAULT_TTL_SECONDS}, maximum ${MAX_TTL_SECONDS}).`,
        },
      },
    },
    verify(args) {
      if (
        args.ttl_seconds !== undefined &&
        (typeof args.ttl_seconds !== "number" ||
          !Number.isFinite(args.ttl_seconds) ||
          args.ttl_seconds <= 0)
      ) {
        return fail("Argument 'ttl_seconds' must be a positive number.");
      }
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.includes("session_id")
        ? pass()
        : fail("desk_session_create did not return a session_id.");
    },
    async execute(args, ctx) {
      const scopes = deriveScopes(ctx);
      if (Object.keys(scopes).length === 0) {
        throw denied("DESK_DENIED: no Vanta Desk capability is granted to this agent.");
      }
      const created = await deskClient.createOwnedSession(ownerOf(ctx), {
        caller: callerOf(ctx),
        scopes,
        ttl_seconds:
          typeof args.ttl_seconds === "number"
            ? Math.min(MAX_TTL_SECONDS, Math.max(1, Math.floor(args.ttl_seconds)))
            : DEFAULT_TTL_SECONDS,
      });
      return JSON.stringify(created);
    },
  }, { anyDeskCapability: true });

  register({
    name: "desk_session_revoke",
    requiredCapability: CONTROL,
    description:
      "Immediately revoke a Vanta Desk session owned by this agent and cancel any pending Approval Cards for that session.",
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
    async execute(args, ctx) {
      const result = await deskClient.revokeOwnedSession(
        ownerOf(ctx),
        (args.session_id as string).trim()
      );
      return JSON.stringify(result);
    },
  }, { anyDeskCapability: true });

  register({
    name: "desk_observe",
    requiredCapability: OBSERVE,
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
      const owner = ownerOf(ctx);
      let sessionId =
        typeof args.session_id === "string" && args.session_id.trim()
          ? args.session_id.trim()
          : undefined;
      let ephemeral = false;
      if (!sessionId) {
        const created = await deskClient.createOwnedSession(owner, {
          caller: `${callerOf(ctx)}:observe`,
          scopes: { [OBSERVE_SCOPE]: "allow" },
          ttl_seconds: 60,
        });
        sessionId = created.session_id;
        ephemeral = true;
      } else if (
        deskClient.ownedSessionScopes(owner, sessionId)[OBSERVE_SCOPE] !== "allow"
      ) {
        throw denied("DESK_DENIED: this session was created without observation access.");
      }
      try {
        const obs = await deskClient.observeOwned(owner, sessionId);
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

  register({
    name: "desk_act",
    requiredCapability: CONTROL,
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
    async execute(args, ctx) {
      const owner = ownerOf(ctx);
      const sessionId = (args.session_id as string).trim();
      const scopes = deskClient.ownedSessionScopes(owner, sessionId);
      if (!CONTROL_SCOPES.some((scope) => scopes[scope] === "ask")) {
        throw denied("DESK_DENIED: this session was created without control access.");
      }
      const response = await deskClient.actOwned(owner, {
        session_id: sessionId,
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

  register({
    name: "desk_approvals_list",
    requiredCapability: CONTROL,
    description:
      "List pending (or resolved) Vanta Desk HITL Approval Cards for this agent's sessions. Only an operator can decide them.",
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
    async execute(args, ctx) {
      const result = await deskClient.listOwnedApprovals(ownerOf(ctx), {
        session_id:
          typeof args.session_id === "string" && args.session_id.trim()
            ? args.session_id.trim()
            : undefined,
        include_resolved: args.include_resolved === true,
      });
      return JSON.stringify(result);
    },
  });

  register({
    name: "desk_audit_verify",
    requiredCapability: OBSERVE,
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
