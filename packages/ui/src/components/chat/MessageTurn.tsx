import { TurnActions } from "./TurnActions.js";
import { ProgressSummary } from "./ProgressSummary.js";
import { memo } from "react";
import { turnVerdict, type ChatTurn } from "../../chatStore.js";
import { formatDuration, formatTokens } from "../../chatFormat.js";
import type { ApprovalRecord } from "../../types.js";
import { Badge, Timestamp } from "../primitives.js";
import type { InspectorTab } from "./Inspector.js";
import { Markdown } from "./Markdown.js";
import { PermissionLink, ToolStep } from "./ToolStep.js";

function statusLine(turn: ChatTurn): string {
  switch (turn.status) {
    case "cancelled":
      return "Turn cancelled.";
    case "failed":
      return `Not completed. ${turn.error ?? ""}`.trim();
    case "unanswered":
      return "No reply has been saved for this message.";
    case "running":
      return turn.stopping ? "Stopping…" : "";
    case "completed":
      return "";
    default: {
      const exhaustive: never = turn.status;
      return exhaustive;
    }
  }
}

function TurnFooter({
  turn,
  onOpenTab,
}: {
  turn: ChatTurn;
  onOpenTab: (tab: InspectorTab) => void;
}) {
  const verdict = turnVerdict(turn.verifications);
  const status = statusLine(turn);
  const facts = [
    turn.durationMs === undefined ? "" : formatDuration(turn.durationMs),
    formatTokens(turn.usage),
  ].filter(Boolean);
  const links: Array<[InspectorTab, number, string]> = [
    ["sources", turn.citations.length, "source"],
    ["files", turn.files.length, "file change"],
  ];
  const shown = links.filter(([, count]) => count > 0);
  const uncited = turn.regulatoryPassed === false;
  if (!verdict && !status && !uncited && facts.length === 0 && shown.length === 0) return null;
  return (
    <footer
      data-turn-footer
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-vp-muted"
    >
      {status ? (
        <span className={turn.status === "failed" ? "text-vp-block" : ""}>{status}</span>
      ) : null}
      {facts.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
      {verdict ? (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span>Verification</span>
          <Badge
            tone={verdict.chip === "PASS" || verdict.chip === "REPAIRED" ? "success" : "danger"}
          >
            <span>{verdict.chip}</span>
          </Badge>
          {verdict.chip !== "PASS" && verdict.reasons.length > 0 ? (
            <span className="break-words">{verdict.reasons.join("; ")}</span>
          ) : null}
        </span>
      ) : null}
      {uncited ? <span>Regulatory Mode did not release a cited answer.</span> : null}
      {shown.map(([tab, count, noun]) => (
        <button
          key={tab}
          type="button"
          onClick={() => onOpenTab(tab)}
          className="cursor-pointer text-vp-electric underline"
        >
          {count} {noun}
          {count === 1 ? "" : "s"}
        </button>
      ))}
    </footer>
  );
}

/** One request and everything that happened because of it, in order. */
export const MessageTurn = memo(function MessageTurn({
  turn,
  reply,
  selectedStepId,
  approvals,
  responding,
  onInspect,
  onOpenTab,
  onRespond,
}: {
  turn: ChatTurn;
  reply: (value: string) => void;
  selectedStepId?: string;
  approvals: readonly ApprovalRecord[];
  responding: ReadonlySet<string>;
  onInspect: (turnId: string, stepId: string) => void;
  onOpenTab: (tab: InspectorTab) => void;
  onRespond: (approvalId: string, approved: boolean) => void;
}) {
  const running = turn.status === "running";
  const waiting = turn.steps.some((step) => step.state === "waiting");
  return (
    <section data-turn={turn.status} aria-label="Conversation turn" className="min-w-0 space-y-3">
      {turn.user ? (
        <div className="min-w-0">
          <article
            data-message-role="user"
            className="rounded-[10px] border border-vp-border bg-vp-fill px-4 py-3"
          >
            <div className="flex items-center gap-2 text-xs text-vp-muted">
              <span className="font-semibold text-vp-text">You</span>
              <Timestamp value={turn.user.timestamp} />
            </div>
            <div className="mt-1 break-words whitespace-pre-wrap">{turn.user.text}</div>
            {turn.user.imageCount > 0 ? (
              <p className="mt-1 text-xs text-vp-muted">
                {turn.user.imageCount} image{turn.user.imageCount === 1 ? "" : "s"} attached
              </p>
            ) : null}
          </article>
          <TurnActions text={turn.user.text} reply={reply} />
        </div>
      ) : null}
      {turn.steps.length > 0 ? (
        <ProgressSummary expanded>
          <ol aria-label="Tool steps" className="space-y-2">
            {turn.steps.map((step) => (
              <ToolStep
                key={step.id}
                step={step}
                selected={step.id === selectedStepId}
                approval={approvals.find((item) => item.id === step.approvalId)}
                responding={responding.has(step.approvalId ?? "")}
                onInspect={() => onInspect(turn.id, step.id)}
                onRespond={onRespond}
              />
            ))}
          </ol>
        </ProgressSummary>
      ) : null}
      {turn.notices.map((notice, index) => (
        <div
          key={`${notice.toolName}-${index}`}
          data-policy-notice
          className="flex flex-wrap items-start gap-2 text-sm"
        >
          <Badge tone="danger">Blocked by policy</Badge>
          <span className="min-w-0 flex-1 break-words text-vp-muted">
            {notice.toolName}: {notice.reason} <PermissionLink blocked={notice} />
          </span>
        </div>
      ))}
      {running || turn.answer ? (
        <div className="min-w-0">
          <article
            data-message-role="assistant"
            // Screen readers announce the reply once, when it is no longer busy.
            aria-live="polite"
            aria-busy={running}
            aria-label={running ? "Streaming assistant response" : "Assistant response"}
            className="min-w-0 px-1"
          >
            <div className="flex items-center gap-2 text-xs text-vp-muted">
              <span className="font-semibold text-vp-text">Vanta</span>
              {turn.answeredAt ? <Timestamp value={turn.answeredAt} /> : null}
            </div>
            <div className="mt-1">
              {turn.answer ? (
                <Markdown text={turn.answer} />
              ) : (
                <p className="text-vp-muted">
                  {waiting ? "Waiting for your approval…" : "Waiting for the model…"}
                </p>
              )}
            </div>
          </article>
          {turn.answer && !running ? <TurnActions text={turn.answer} reply={reply} /> : null}
        </div>
      ) : null}
      <TurnFooter turn={turn} onOpenTab={onOpenTab} />
    </section>
  );
});
