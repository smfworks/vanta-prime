import { BotResourceLink } from "./bots/BotResourceLink.js";
import { useState, type FormEvent, type ReactNode } from "react";
import {
  MODE_LABELS,
  availableModes,
  capabilityMode,
  modePatch,
  type CapabilityMode,
} from "../capabilityGroups.js";
import {
  ROUTE_CRITERIA,
  agentStatusLabel,
  describeRouteMatch,
  slugify,
  type AgentMessageView,
  type AgentProfileView,
  type RoutingRuleView,
} from "../phase7Ui.js";
import type { CapMeta } from "../types.js";
import { IconPlus, IconRefresh } from "./icons.js";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Select,
  StatusBadge,
  Switch,
  Tabs,
  TextArea,
  TextField,
  Timestamp,
  listItemClass,
  type StatusTone,
} from "./primitives.js";

const TABS = [
  { id: "profiles", label: "Profiles" },
  { id: "routes", label: "Routing rules" },
  { id: "messages", label: "Messages" },
] as const;

type AgentsTab = (typeof TABS)[number]["id"];

/** Saves reject with a readable error, so the form can stay open and show it. */
export interface AgentActions {
  onSaveAgent: (id: string | null, input: Record<string, unknown>) => Promise<void>;
  onDeleteAgent: (agent: AgentProfileView) => void;
  onToggleAgent: (agent: AgentProfileView, enabled: boolean) => void;
  /** `replaces` is the id of the rule being edited, or null for a new rule. */
  onSaveRoute: (rule: RoutingRuleView, replaces: string | null) => Promise<void>;
  onDeleteRoute: (rule: RoutingRuleView) => void;
}

function messageTone(status: string): StatusTone {
  if (status === "delivered") return "verified";
  if (status === "denied" || status === "failed") return "block";
  if (status === "queued") return "warn";
  return "muted";
}

function EditorDialog({
  title,
  submitLabel,
  ready,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  submitLabel: string;
  ready: boolean;
  onSubmit: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError("");
    try {
      await onSubmit();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "The gateway did not say why.");
      setSaving(false);
    }
  }

  return (
    <Dialog title={title} size="lg" onClose={onClose}>
      <form className="mt-4 space-y-4" onSubmit={(event) => void submit(event)}>
        {children}
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-vp-block/40 bg-vp-block/10 px-3 py-2 text-sm"
          >
            <strong className="text-vp-block">Not saved.</strong> {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!ready || saving}>
            {saving ? "Saving…" : submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AgentEditor({
  agent,
  meta,
  onSave,
  onClose,
}: {
  /** Null creates a new agent. */
  agent: AgentProfileView | null;
  meta: readonly CapMeta[];
  onSave: AgentActions["onSaveAgent"];
  onClose: () => void;
}) {
  const [name, setName] = useState(agent?.name ?? "");
  const [customId, setCustomId] = useState<string | null>(null);
  const [description, setDescription] = useState(agent?.description ?? "");
  const [instructions, setInstructions] = useState(agent?.systemPrompt ?? "");
  const [skills, setSkills] = useState(agent?.skills.join(", ") ?? "");
  const [modes, setModes] = useState<Record<string, CapabilityMode>>(() =>
    Object.fromEntries(
      meta.map((cap) => {
        const grant = agent?.capabilities[cap.key];
        const approval = grant?.approval === "allow" ? "allow" : "ask";
        return [cap.key, capabilityMode(cap.key, grant && { enabled: grant.enabled, approval })];
      })
    )
  );
  const [initialModes] = useState(modes);
  const id = agent?.id ?? customId ?? slugify(name);
  const changed = meta.filter((cap) => modes[cap.key] !== initialModes[cap.key]);
  const newlyAllowed = changed.filter((cap) => cap.risk === "high" && modes[cap.key] === "allow");
  const granted = meta.filter((cap) => modes[cap.key] !== "off").length;

  return (
    <EditorDialog
      title={agent ? `Edit ${agent.name}` : "New agent"}
      submitLabel={agent ? "Save changes" : "Create agent"}
      ready={Boolean(name.trim() && id && description.trim() && instructions.trim())}
      onClose={onClose}
      onSubmit={() =>
        onSave(agent?.id ?? null, {
          ...(agent ? {} : { id }),
          name: name.trim(),
          description: description.trim(),
          systemPrompt: instructions,
          skills: skills
            .split(",")
            .map((skill) => skill.trim())
            .filter(Boolean),
          // Sending grants replaces all of them, so leave them out unless one changed.
          ...(changed.length > 0
            ? {
                capabilities: {
                  ...agent?.capabilities,
                  ...Object.fromEntries(
                    changed.map((cap) => [cap.key, modePatch(modes[cap.key]!)])
                  ),
                },
              }
            : {}),
        })
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Name" value={name} onChange={setName} maxLength={128} />
        {agent ? (
          <TextField
            label="ID"
            mono
            value={id}
            readOnly
            onChange={() => undefined}
            hint="Cannot be changed."
          />
        ) : (
          <TextField
            label="ID"
            mono
            value={id}
            onChange={setCustomId}
            hint="Lowercase letters, numbers, hyphens and underscores."
          />
        )}
      </div>
      <TextField
        label="Description"
        value={description}
        onChange={setDescription}
        maxLength={1024}
        hint="What this agent is for, in one sentence."
      />
      <TextArea
        label="Instructions"
        rows={5}
        value={instructions}
        onChange={setInstructions}
        maxLength={32_000}
        hint="The agent follows these in every conversation."
      />
      <TextField
        label="Skills"
        value={skills}
        onChange={setSkills}
        placeholder="release-notes, triage"
        hint="Skill names, separated by commas."
      />
      {meta.length > 0 ? (
        <details className="rounded-[10px] border border-vp-border px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium">
            Permissions{" "}
            <span className="font-normal text-vp-muted">
              ({granted} of {meta.length} on)
            </span>
          </summary>
          <p className="mt-2 text-xs text-vp-muted">
            An agent can never do more than the console-wide Permissions allow.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {meta.map((cap) => (
              <Select
                key={cap.key}
                label={cap.label}
                value={modes[cap.key]!}
                options={availableModes(cap.key).map((mode) => ({
                  value: mode,
                  label: MODE_LABELS[mode],
                }))}
                onChange={(mode) =>
                  setModes((prev) => ({ ...prev, [cap.key]: mode as CapabilityMode }))
                }
              />
            ))}
          </div>
        </details>
      ) : null}
      {newlyAllowed.length > 0 ? (
        <p
          role="status"
          className="rounded-md border border-vp-warn/40 bg-vp-warn/10 px-3 py-2 text-sm"
        >
          <strong className="text-vp-warn">High risk.</strong> Saving lets this agent use{" "}
          {newlyAllowed.map((cap) => cap.label).join(", ")} without asking you.
        </p>
      ) : null}
    </EditorDialog>
  );
}

function RouteEditor({
  rule,
  agents,
  suggestedPriority,
  onSave,
  onClose,
}: {
  /** Null creates a new rule. */
  rule: RoutingRuleView | null;
  agents: readonly AgentProfileView[];
  suggestedPriority: number;
  onSave: AgentActions["onSaveRoute"];
  onClose: () => void;
}) {
  const [id, setId] = useState(rule?.id ?? "");
  const [priority, setPriority] = useState(String(rule?.priority ?? suggestedPriority));
  const [target, setTarget] = useState(rule?.targetAgentId ?? "");
  const [anyMessage, setAnyMessage] = useState(rule?.match.default === true);
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [criteria, setCriteria] = useState<Record<string, string>>(() =>
    Object.fromEntries(ROUTE_CRITERIA.map(({ key }) => [key, String(rule?.match[key] ?? "")]))
  );
  const filled = Object.entries(criteria).filter(([, value]) => value.trim());
  const targets = agents.map((agent) => ({ value: agent.id, label: agent.name }));
  if (!target) targets.unshift({ value: "", label: "Choose an agent…" });
  // Keep a deleted target visible, so opening the rule does not silently change it.
  if (target && !agents.some((agent) => agent.id === target)) {
    targets.unshift({ value: target, label: `${target} (missing)` });
  }

  return (
    <EditorDialog
      title={rule ? "Edit routing rule" : "New routing rule"}
      submitLabel={rule ? "Save changes" : "Create rule"}
      ready={Boolean(
        id.trim() && /^-?\d+$/.test(priority.trim()) && target && (anyMessage || filled.length > 0)
      )}
      onClose={onClose}
      onSubmit={() =>
        onSave(
          {
            id: id.trim(),
            priority: Number(priority),
            targetAgentId: target,
            enabled,
            match: anyMessage
              ? { default: true }
              : Object.fromEntries(filled.map(([key, value]) => [key, value.trim()])),
          },
          rule?.id ?? null
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Rule ID"
          mono
          value={id}
          onChange={setId}
          placeholder="release-questions"
          hint="Lowercase letters, numbers, dots, hyphens and underscores."
        />
        <TextField
          label="Priority"
          type="number"
          step={1}
          value={priority}
          onChange={setPriority}
          hint="Lower numbers are checked first."
        />
      </div>
      <Select label="Send to" value={target} options={targets} onChange={setTarget} />
      <fieldset className="space-y-3 rounded-[10px] border border-vp-border p-4">
        <legend className="px-1 text-sm font-medium">When</legend>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={anyMessage}
            onChange={(event) => setAnyMessage(event.target.checked)}
            className="accent-vp-electric"
          />
          Any message
        </label>
        {anyMessage ? null : (
          <>
            <p className="text-xs text-vp-muted">
              Fill in at least one. Every condition you fill in must match.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {ROUTE_CRITERIA.map(({ key, label, placeholder }) => (
                <TextField
                  key={key}
                  label={label}
                  value={criteria[key]!}
                  placeholder={placeholder}
                  onChange={(value) => setCriteria((prev) => ({ ...prev, [key]: value }))}
                />
              ))}
            </div>
          </>
        )}
      </fieldset>
      <Switch label="Rule enabled" checked={enabled} onChange={setEnabled} />
    </EditorDialog>
  );
}

function AgentCard({
  agent,
  meta,
  onEdit,
  actions,
}: {
  agent: AgentProfileView;
  meta: readonly CapMeta[];
  onEdit: () => void;
  actions: AgentActions;
}) {
  const grants = Object.entries(agent.capabilities ?? {}).filter(([, grant]) => grant.enabled);
  return (
    <article data-agent-id={agent.id} aria-label={agent.name} className={listItemClass()}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{agent.name}</h3>
            <BotResourceLink section="studio" id={agent.id} />
            <StatusBadge
              status={agentStatusLabel(agent.enabled)}
              tone={agent.enabled ? "verified" : "muted"}
            />
          </div>
          <p className="font-mono text-xs text-vp-muted">{agent.id}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" aria-label={`Edit ${agent.name}`} onClick={onEdit}>
            Edit
          </Button>
          <Button
            size="sm"
            aria-label={`${agent.enabled ? "Disable" : "Enable"} ${agent.name}`}
            onClick={() => actions.onToggleAgent(agent, !agent.enabled)}
          >
            {agent.enabled ? "Disable" : "Enable"}
          </Button>
          <Button
            size="sm"
            variant="danger"
            aria-label={`Delete ${agent.name}`}
            onClick={() => actions.onDeleteAgent(agent)}
          >
            Delete
          </Button>
        </div>
      </div>
      <p className="mt-2 text-sm text-vp-muted">{agent.description}</p>
      <dl className="mt-3 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[7rem_1fr]">
        <dt className="text-vp-muted">Workspace</dt>
        <dd data-agent-workspace={agent.id} className="font-mono">
          {agent.workspaceRoot}
        </dd>
        <dt className="text-vp-muted">Skills</dt>
        <dd data-agent-skills={agent.id}>{agent.skills.join(", ") || "None"}</dd>
        <dt className="text-vp-muted">Permissions</dt>
        <dd data-agent-grants={agent.id}>
          {grants.length === 0
            ? "None. Everything is off."
            : grants
                .map(([key, grant]) => {
                  const label = meta.find((cap) => cap.key === key)?.label ?? key;
                  return `${label} (${grant.approval === "allow" ? "allow" : "ask"})`;
                })
                .join(", ")}
        </dd>
      </dl>
    </article>
  );
}

export function AgentsRoutingPanel({
  agents,
  routes,
  messages,
  meta,
  actions,
  onRefresh,
}: {
  agents: AgentProfileView[];
  routes: RoutingRuleView[];
  messages: AgentMessageView[];
  meta: readonly CapMeta[];
  actions: AgentActions;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<AgentsTab>("profiles");
  const [agentEditor, setAgentEditor] = useState<{ agent: AgentProfileView | null } | null>(null);
  const [routeEditor, setRouteEditor] = useState<{ rule: RoutingRuleView | null } | null>(null);
  const agentName = (id: string): string => agents.find((agent) => agent.id === id)?.name ?? id;
  const ordered = routes.toSorted((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  return (
    <Card
      id="agents"
      title="Agents & routing"
      description="Who does the work, and which messages reach them."
      actions={
        <Button size="sm" onClick={onRefresh}>
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </Button>
      }
    >
      <Tabs
        label="Agents and routing views"
        value={tab}
        tabs={TABS}
        onChange={setTab}
        actions={
          tab === "profiles" ? (
            <Button size="sm" variant="primary" onClick={() => setAgentEditor({ agent: null })}>
              <IconPlus className="h-3.5 w-3.5" /> New agent
            </Button>
          ) : tab === "routes" ? (
            <Button
              size="sm"
              variant="primary"
              disabled={agents.length === 0}
              title={agents.length === 0 ? "Create an agent first" : undefined}
              onClick={() => setRouteEditor({ rule: null })}
            >
              <IconPlus className="h-3.5 w-3.5" /> New rule
            </Button>
          ) : null
        }
      >
        {tab === "profiles" ? (
          agents.length === 0 ? (
            <EmptyState title="No agents yet">
              An agent has its own instructions, skills and permissions. Everything starts off.
            </EmptyState>
          ) : (
            <div className="space-y-3">
              {agents.map((agent) => (
                <AgentCard
                  key={agent.id}
                  agent={agent}
                  meta={meta}
                  actions={actions}
                  onEdit={() => setAgentEditor({ agent })}
                />
              ))}
            </div>
          )
        ) : null}

        {tab === "routes" ? (
          ordered.length === 0 ? (
            <EmptyState title="No routing rules">
              Rules decide which agent handles a message. The first match wins.
            </EmptyState>
          ) : (
            <ol className="space-y-3">
              {ordered.map((rule) => (
                <li
                  key={rule.id}
                  data-route-id={rule.id}
                  className={`${listItemClass()} flex flex-wrap items-center justify-between gap-3`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {describeRouteMatch(rule.match)} → {agentName(rule.targetAgentId)}
                      <StatusBadge
                        status={rule.enabled ? "enabled" : "disabled"}
                        tone={rule.enabled ? "verified" : "muted"}
                      />
                      {agents.some((agent) => agent.id === rule.targetAgentId) ? null : (
                        <Badge tone="danger">Agent missing</Badge>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-xs text-vp-muted">
                      {rule.id} · priority {rule.priority}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      aria-label={`Edit rule ${rule.id}`}
                      onClick={() => setRouteEditor({ rule })}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      aria-label={`Delete rule ${rule.id}`}
                      onClick={() => actions.onDeleteRoute(rule)}
                    >
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
          )
        ) : null}

        {tab === "messages" ? (
          <div className="space-y-3">
            <p data-agent-isolation="notice" className="text-xs leading-5 text-vp-muted">
              The gateway stamps who sent each message, and agents cannot change that. A relayed
              message never carries the sender&apos;s permissions.
            </p>
            {messages.length === 0 ? (
              <EmptyState title="No messages between agents yet" />
            ) : (
              messages.map((message) => (
                <article
                  key={message.id}
                  data-agent-message={message.id}
                  className={listItemClass()}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium">
                      {agentName(message.fromAgentId)} → {agentName(message.toAgentId)}
                    </p>
                    <StatusBadge status={message.status} tone={messageTone(message.status)} />
                  </div>
                  <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-vp-muted">
                    <span>
                      from{" "}
                      <span data-message-origin={message.id} className="font-mono">
                        {message.origin}
                      </span>
                    </span>
                    <span data-message-hops={message.id}>hop {message.hopDepth}</span>
                    <Timestamp value={message.createdAt} />
                  </p>
                </article>
              ))
            )}
          </div>
        ) : null}
      </Tabs>

      {agentEditor ? (
        <AgentEditor
          agent={agentEditor.agent}
          meta={meta}
          onSave={actions.onSaveAgent}
          onClose={() => setAgentEditor(null)}
        />
      ) : null}
      {routeEditor ? (
        <RouteEditor
          rule={routeEditor.rule}
          agents={agents}
          suggestedPriority={(ordered.at(-1)?.priority ?? 0) + 10}
          onSave={actions.onSaveRoute}
          onClose={() => setRouteEditor(null)}
        />
      ) : null}
    </Card>
  );
}
