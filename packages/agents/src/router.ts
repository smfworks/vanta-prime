import { globToRegExp, type AuditLog } from "@vanta-prime/policy";
import {
  AGENT_DISABLED,
  AGENT_NOT_FOUND,
  AGENT_ROUTE_RESOLVED,
  NO_MATCHING_ROUTE,
  AgentError,
} from "./errors.js";
import {
  parseRoutingEnvelope,
  type RoutingEnvelope,
  type RoutingResolution,
  type RoutingRule,
} from "./schema.js";
import type { AgentProfileStore } from "./store.js";

export interface AgentRouterOptions {
  store: AgentProfileStore;
  audit?: AuditLog;
}

function envelopeChannelId(envelope: RoutingEnvelope): string | undefined {
  if (envelope.channelId) return envelope.channelId;
  if (envelope.origin?.startsWith("channel:")) {
    return envelope.origin.slice("channel:".length);
  }
  return undefined;
}

function patternMatches(pattern: string, envelope: RoutingEnvelope): boolean {
  const haystacks = [envelope.topic, envelope.text, envelope.pattern].filter(
    (value): value is string => typeof value === "string" && value.length > 0
  );
  if (haystacks.length === 0) return false;
  const regex = globToRegExp(pattern);
  return haystacks.some((value) => regex.test(value) || value === pattern);
}

export function ruleMatches(rule: RoutingRule, envelope: RoutingEnvelope): boolean {
  if (!rule.enabled) return false;
  const match = rule.match;
  if (match.default) return true;
  if (match.origin !== undefined && envelope.origin !== match.origin) return false;
  if (match.channelId !== undefined && envelopeChannelId(envelope) !== match.channelId) {
    return false;
  }
  if (match.topic !== undefined && envelope.topic !== match.topic) return false;
  if (match.intent !== undefined && envelope.intent !== match.intent) return false;
  if (match.pattern !== undefined && !patternMatches(match.pattern, envelope)) {
    return false;
  }
  return Boolean(
    match.origin || match.channelId || match.topic || match.pattern || match.intent
  );
}

function compareRules(left: RoutingRule, right: RoutingRule): number {
  if (left.priority !== right.priority) return left.priority - right.priority;
  return left.id.localeCompare(right.id);
}

export class AgentRouter {
  private readonly store: AgentProfileStore;
  private readonly audit?: AuditLog;

  constructor(options: AgentRouterOptions) {
    this.store = options.store;
    this.audit = options.audit;
  }

  listRules(): RoutingRule[] {
    return this.store.listRules();
  }

  setRules(rules: unknown): RoutingRule[] {
    return this.store.setRules(rules);
  }

  resolve(envelopeInput: unknown): RoutingResolution {
    const envelope = parseRoutingEnvelope(envelopeInput);
    const matched = this.store
      .listRules()
      .filter((rule) => ruleMatches(rule, envelope))
      .sort(compareRules)[0];

    if (!matched) {
      const reason = "No enabled routing rule matched the envelope.";
      this.audit?.append({
        sessionId: "agents",
        agentId: "router",
        toolName: "agents.routes.resolve",
        hookId: "agents.router",
        outcome: "block",
        code: NO_MATCHING_ROUTE,
        reason,
      });
      throw new AgentError(NO_MATCHING_ROUTE, reason);
    }

    const profile = this.store.get(matched.targetAgentId);
    if (!profile) {
      const reason = `Routing rule '${matched.id}' targets missing agent '${matched.targetAgentId}'.`;
      this.audit?.append({
        sessionId: "agents",
        agentId: matched.targetAgentId,
        toolName: "agents.routes.resolve",
        hookId: "agents.router",
        outcome: "block",
        code: AGENT_NOT_FOUND,
        reason,
      });
      throw new AgentError(AGENT_NOT_FOUND, reason);
    }
    if (!profile.enabled) {
      const reason = `Routing rule '${matched.id}' targets disabled agent '${profile.id}'.`;
      this.audit?.append({
        sessionId: "agents",
        agentId: profile.id,
        toolName: "agents.routes.resolve",
        hookId: "agents.router",
        outcome: "block",
        code: AGENT_DISABLED,
        reason,
      });
      throw new AgentError(AGENT_DISABLED, reason);
    }

    const decision = Object.freeze({
      immutable: true as const,
      ruleId: matched.id,
      targetAgentId: profile.id,
      envelope: Object.freeze({ ...envelope }),
      resolvedAt: new Date().toISOString(),
    });
    this.audit?.append({
      sessionId: "agents",
      agentId: profile.id,
      toolName: "agents.routes.resolve",
      hookId: "agents.router",
      outcome: "allow",
      code: AGENT_ROUTE_RESOLVED,
      reason: `rule=${matched.id} agent=${profile.id}`,
    });
    return {
      profile,
      ruleId: matched.id,
      decision,
    };
  }
}
