import { useState } from "react";
import {
  agentStatusLabel,
  enabledCapabilityGrants,
  type AgentMessageView,
  type AgentProfileView,
  type Phase7Tone,
  type RoutingRuleView,
} from "../phase7Ui.js";
import { IconNodes, IconRefresh } from "./icons.js";
import { SectionTitle } from "./primitives.js";

const BADGE_TONES: Record<Phase7Tone, string> = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
};

type AgentsTab = "profiles" | "routes" | "messages";

function StatusBadge({ status, tone }: { status: string; tone: Phase7Tone }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] ${BADGE_TONES[tone]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

function messageTone(status: string): Phase7Tone {
  if (status === "delivered") return "verified";
  if (status === "denied" || status === "failed") return "block";
  if (status === "queued") return "warn";
  return "muted";
}

export function AgentsRoutingPanel({
  agents,
  routes,
  messages,
  onRefresh,
}: {
  agents: AgentProfileView[];
  routes: RoutingRuleView[];
  messages: AgentMessageView[];
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<AgentsTab>("profiles");

  return (
    <section id="agents" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconNodes />}
          kicker="Profiles, routes, and stamped hops"
          title="Multi-Agent Routing & Messaging"
          meta={`${agents.length} agents · ${routes.length} rules · ${messages.length} messages`}
        />
        <button
          type="button"
          onClick={onRefresh}
          className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
        >
          <IconRefresh className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      <div className="space-y-4 p-5">
        <p
          data-agent-isolation="notice"
          className="rounded-xl border border-vp-electric/30 bg-vp-electric/10 px-3 py-2 text-xs leading-5 text-vp-text"
        >
          Gateway-mediated sends stamp an immutable origin of agent:&lt;id&gt;. Relays keep
          hop counts and never inherit another agent&apos;s capability grants.
        </p>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Multi-agent views">
          {(
            [
              ["profiles", "Profiles"],
              ["routes", "Routing rules"],
              ["messages", "Messages"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium ${
                tab === id
                  ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                  : "vp-button-ghost"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "profiles" ? (
          <div className="space-y-3">
            {agents.length === 0 ? (
              <p className="text-xs text-vp-muted">No agent profiles registered.</p>
            ) : (
              agents.map((agent) => (
                <article
                  key={agent.id}
                  data-agent-id={agent.id}
                  className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-4 py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-vp-text">{agent.name}</div>
                      <div className="font-mono text-[10px] text-vp-muted">{agent.id}</div>
                    </div>
                    <StatusBadge
                      status={agentStatusLabel(agent.enabled)}
                      tone={agent.enabled ? "verified" : "muted"}
                    />
                  </div>
                  <p className="mt-2 text-xs leading-5 text-vp-muted">{agent.description}</p>
                  <div
                    data-agent-workspace={agent.id}
                    className="mt-2 font-mono text-[10px] text-vp-muted"
                  >
                    workspace {agent.workspaceRoot}
                  </div>
                  <div
                    data-agent-skills={agent.id}
                    className="mt-1 font-mono text-[10px] text-vp-text"
                  >
                    skills {agent.skills.length > 0 ? agent.skills.join(", ") : "none"}
                  </div>
                  <div
                    data-agent-grants={agent.id}
                    className="mt-1 font-mono text-[10px] text-vp-text"
                  >
                    grants{" "}
                    {enabledCapabilityGrants(agent.capabilities).join(", ") || "deny-by-default"}
                  </div>
                </article>
              ))
            )}
          </div>
        ) : null}

        {tab === "routes" ? (
          <div className="space-y-2">
            {routes.length === 0 ? (
              <p className="text-xs text-vp-muted">No routing rules configured.</p>
            ) : (
              routes.map((rule) => (
                <div
                  key={rule.id}
                  data-route-id={rule.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-vp-border/70 bg-vp-void/40 px-4 py-3"
                >
                  <div>
                    <div className="font-mono text-xs text-vp-text">{rule.id}</div>
                    <div className="mt-1 font-mono text-[10px] text-vp-muted">
                      priority {rule.priority} → {rule.targetAgentId}
                    </div>
                  </div>
                  <StatusBadge
                    status={rule.enabled ? "enabled" : "disabled"}
                    tone={rule.enabled ? "verified" : "muted"}
                  />
                </div>
              ))
            )}
          </div>
        ) : null}

        {tab === "messages" ? (
          <div className="space-y-2">
            {messages.length === 0 ? (
              <p className="text-xs text-vp-muted">No agent-to-agent messages yet.</p>
            ) : (
              messages.map((message) => (
                <article
                  key={message.id}
                  data-agent-message={message.id}
                  className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-4 py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono text-xs text-vp-text">
                      {message.fromAgentId} → {message.toAgentId}
                    </div>
                    <StatusBadge status={message.status} tone={messageTone(message.status)} />
                  </div>
                  <div
                    data-message-origin={message.id}
                    className="mt-2 font-mono text-[10px] text-vp-electric"
                  >
                    {message.origin}
                  </div>
                  <div
                    data-message-hops={message.id}
                    className="mt-1 font-mono text-[10px] text-vp-muted"
                  >
                    hop {message.hopDepth}
                  </div>
                </article>
              ))
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
