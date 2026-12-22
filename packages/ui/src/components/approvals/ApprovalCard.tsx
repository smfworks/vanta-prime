import { useEffect, useId, useState, type ReactNode } from "react";
import {
  approvalCapability,
  approvalSentenceParts,
  expiryStatus,
  formatApprovalPreview,
  previewLines,
  revealHidden,
  truncatePreview,
  type ApprovalPreviewKind,
} from "../../approvalPreview.js";
import { closedLabel } from "../../approvalQueue.js";
import { areaHref, isRoutableSessionId } from "../../router.js";
import type { ApprovalRecord } from "../../types.js";
import { IconAlert } from "../icons.js";
import { Badge, Button } from "../primitives.js";
import { DiffView } from "../ui/DiffView.js";

const PREVIEW_LABELS: Record<ApprovalPreviewKind, string> = {
  diff: "Proposed changes",
  content: "Proposed content",
  command: "Command",
  args: "Request details",
};

function useClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-1.5">
      <dt className="shrink-0">{label}</dt>
      <dd className="min-w-0 font-mono break-all text-vp-text">{children}</dd>
    </div>
  );
}

function Preview({ approval }: { approval: ApprovalRecord }) {
  const [expanded, setExpanded] = useState(false);
  const preview = formatApprovalPreview(approval);
  const shown = expanded
    ? preview.body
    : truncatePreview(preview.body, previewLines(preview.kind)).visible;
  const label = PREVIEW_LABELS[preview.kind];
  return (
    <div className="min-w-0">
      {preview.note ? <p className="mb-2 text-xs text-vp-text">{preview.note}</p> : null}
      <h4 className="text-xs font-semibold text-vp-text">{label}</h4>
      <div className="mt-1">
        {preview.kind === "diff" ? (
          <DiffView diff={preview.body} shown={shown} label={label} />
        ) : (
          <pre
            tabIndex={0}
            aria-label={label}
            role="region"
            className="vp-scroll max-h-60 overflow-y-auto rounded-md border border-vp-border bg-vp-void p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-vp-text"
          >
            {revealHidden(shown)}
          </pre>
        )}
      </div>
      {preview.truncated ? (
        <Button
          size="sm"
          className="mt-2"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show less" : `Show ${preview.hiddenLineCount} more lines`}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * One request for permission. There is no keyboard shortcut and no focus is
 * taken, so approving always means moving to the button and pressing it.
 */
export function ApprovalCard({
  approval,
  responding,
  inline = false,
  onRespond,
}: {
  approval: ApprovalRecord;
  /** An answer was sent and the gateway has not confirmed it yet. */
  responding: boolean;
  /** Shown inside its own conversation, so the session is already clear. */
  inline?: boolean;
  onRespond: (id: string, approved: boolean) => void;
}) {
  const titleId = useId();
  const closed = closedLabel(approval.status);
  const now = useClock(closed === null);
  const expiry = expiryStatus(approval.expiresAt, now);
  const expired = closed === null && expiry?.expired === true;
  const { lead, target } = approvalSentenceParts(approval);
  const locked = responding || expired || closed !== null;
  const sessionId = approval.sessionId;
  const state = closed ? "closed" : expired ? "expired" : responding ? "responding" : "pending";

  return (
    <article
      // J and K move focus here. Answering still takes a separate button press.
      tabIndex={-1}
      data-approval={approval.id}
      data-approval-state={state}
      aria-labelledby={titleId}
      className={`vp-panel min-w-0 space-y-3 rounded-[10px] p-4 ${closed || expired ? "" : "vp-panel-warn"}`}
    >
      <h3 id={titleId} className="text-sm leading-6 font-semibold break-words text-vp-text">
        {lead}
        {target ? (
          <>
            {" "}
            <code className="font-mono text-[13px] break-all text-vp-electric">{target}</code>
          </>
        ) : null}
        .
      </h3>
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          tone={approval.riskLevel === "high" ? "danger" : "attention"}
          icon={<IconAlert className="h-3 w-3 shrink-0" />}
        >
          {approval.riskLevel === "high" ? "High risk" : "Medium risk"}
        </Badge>
        <span className="font-mono text-xs break-all text-vp-muted">
          {approvalCapability(approval)}
        </span>
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-vp-muted">
        <Fact label="Requested by">{approval.agentId ?? "unknown"}</Fact>
        {!inline && sessionId ? (
          <Fact label="Session">
            {approval.source === "agent.prompt" && isRoutableSessionId(sessionId) ? (
              <a href={areaHref("chat", sessionId)} className="text-vp-electric underline">
                {sessionId}
              </a>
            ) : (
              sessionId
            )}
          </Fact>
        ) : null}
        <Fact label="Runs on">{approval.backend ?? "unknown"}</Fact>
        <Fact label="Tool">{approval.toolName}</Fact>
      </dl>
      {approval.summary ? (
        <p className="text-xs leading-5 break-words text-vp-muted">{revealHidden(approval.summary)}</p>
      ) : null}
      <Preview approval={approval} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-xs text-vp-muted">
          {closed ? (
            <Badge tone={approval.status === "approved" ? "success" : "neutral"}>{closed}</Badge>
          ) : expired ? (
            <span className="font-semibold text-vp-text">Expired. Nothing ran.</span>
          ) : responding ? (
            "Sending your answer…"
          ) : expiry ? (
            <span
              role="timer"
              className={expiry.soon ? "font-semibold text-vp-warn" : ""}
            >
              {expiry.label}
            </span>
          ) : null}
        </p>
        <Button
          disabled={locked}
                    aria-describedby={titleId}
          onClick={() => onRespond(approval.id, false)}
        >
          Deny
        </Button>
        <Button
          variant="primary"
          disabled={locked}
          aria-describedby={titleId}
          onClick={() => onRespond(approval.id, true)}
        >
          Approve once
        </Button>
      </div>
    </article>
  );
}
