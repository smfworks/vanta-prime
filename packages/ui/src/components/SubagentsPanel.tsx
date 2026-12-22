import type { SubagentShape } from "../types.js";
import { IconRefresh } from "./icons.js";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  StatusBadge,
  Timestamp,
  listItemClass,
  type StatusTone,
} from "./primitives.js";

export function isSubagentActive(child: { status: string }): boolean {
  return child.status === "running" || child.status === "queued";
}

function statusTone(status: string): StatusTone {
  if (status === "completed") return "verified";
  if (status === "failed" || status === "error") return "block";
  return "muted";
}

export function SubagentsPanel({
  subagents,
  onRefresh,
  onKill,
  onKillAll,
}: {
  subagents: SubagentShape[];
  onRefresh: () => void;
  onKill: (id: string) => void;
  onKillAll: () => void;
}) {
  const active = subagents.filter(isSubagentActive).length;
  return (
    <Card
      id="subagents"
      title="Subagents"
      description="Helpers an agent starts for part of its work, with fewer permissions than its own."
      actions={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={onRefresh}>
            <IconRefresh className="h-3.5 w-3.5" /> Refresh
          </Button>
          {active > 0 ? (
            <Button size="sm" variant="danger" onClick={onKillAll}>
              Stop all
            </Button>
          ) : null}
        </div>
      }
    >
      {subagents.length === 0 ? (
        <EmptyState title="No subagents yet">
          They appear here when an agent hands off part of a task. You can stop one at any time.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {subagents.map((child) => (
            <li
              key={child.id}
              data-subagent={child.id}
              className={`${listItemClass()} flex flex-wrap items-start justify-between gap-3`}
            >
              <div className="min-w-0 flex-1 basis-60">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-medium">{child.name ?? child.id}</h3>
                  {child.status === "running" ? (
                    <Badge tone="active">running</Badge>
                  ) : (
                    <StatusBadge status={child.status} tone={statusTone(child.status)} />
                  )}
                </div>
                <p className="mt-1 text-sm text-vp-muted">{child.task}</p>
                <p className="mt-1 text-xs text-vp-muted">
                  {child.role} · runs in {child.isolation ?? child.backend} ·{" "}
                  {child.capabilities.length}{" "}
                  {child.capabilities.length === 1 ? "permission" : "permissions"}
                  {child.usage
                    ? ` · ${child.usage.rounds} rounds · ${child.usage.tokens} tokens · ${child.usage.toolCalls} tool calls`
                    : ""}
                  {child.killedAt ? (
                    <>
                      {" "}
                      · stopped <Timestamp value={child.killedAt} />
                    </>
                  ) : null}
                  {child.terminationVerified === true ? " · confirmed stopped" : ""}
                </p>
              </div>
              {isSubagentActive(child) ? (
                <Button
                  size="sm"
                  variant="danger"
                  aria-label={`Stop ${child.name ?? child.id}`}
                  onClick={() => onKill(child.id)}
                >
                  Stop
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
