import { useState } from "react";
import {
  capabilityForTool,
  formatApprovalPreview,
  truncatePreview,
} from "../approvalPreview.js";
import type { ApprovalRecord } from "../types.js";
import { IconAlert, IconCheck, IconX } from "./icons.js";
import { SectionTitle } from "./primitives.js";

function previewLabel(kind: ReturnType<typeof formatApprovalPreview>["kind"]): string {
  switch (kind) {
    case "diff":
      return "Diff preview";
    case "content":
      return "Content preview";
    case "command":
      return "Command preview";
    case "args":
      return "Argument preview";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

export function ApprovalBanner({
  approvals,
  compact = false,
  onRespond,
}: {
  approvals: ApprovalRecord[];
  /** On narrow screens, hide the preview until asked so the page below stays visible. */
  compact?: boolean;
  onRespond: (id: string, approved: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState(false);
  if (approvals.length === 0) return null;

  const current = approvals[0]!;
  const preview = formatApprovalPreview(current);
  const shown = expanded ? preview.body : truncatePreview(preview.body).visible;
  const capability = capabilityForTool(current.toolName);
  const wideOnly = compact && !details ? "hidden lg:block" : "";

  return (
    <div className="sticky top-14 z-20 shrink-0">
      <section
        id="approval-banner"
        aria-label="Pending approvals"
        className="vp-panel vp-panel-warn overflow-hidden rounded-2xl"
      >
        <div
          className={`flex-wrap items-center justify-between gap-3 border-b border-vp-warn/20 bg-vp-warn/[0.04] px-5 py-3 ${
            compact ? "hidden lg:flex" : "flex"
          }`}
        >
          <SectionTitle
            icon={<IconAlert />}
            kicker="Human in the loop"
            title="Pending approvals"
            meta={`${approvals.length} waiting`}
            tone="warn"
          />
          <span className="vp-pulse rounded-full border border-vp-warn/40 bg-vp-warn/10 px-2 py-1 text-xs text-vp-warn">
            Action needed
          </span>
        </div>
        <div className={`space-y-3 ${compact ? "p-2 lg:p-4" : "p-4"}`}>
          <div
            className={`rounded-xl border border-vp-warn/25 bg-vp-void/50 ${
              compact ? "vp-scroll max-h-[40dvh] overflow-y-auto p-3" : "p-4"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-vp-text">
                    {current.toolName}
                  </span>
                  <span className="rounded-full border border-vp-warn/40 px-2 py-0.5 text-xs text-vp-warn">
                    {current.riskLevel} risk
                  </span>
                  <span className="rounded-full border border-vp-border/80 px-2 py-0.5 font-mono text-xs text-vp-muted">
                    {capability}
                  </span>
                </div>
                <div className="mt-1 text-xs leading-5 text-vp-muted">
                  {current.summary}
                </div>
                <div className={`mt-2 space-x-3 font-mono text-xs text-vp-muted ${wideOnly}`}>
                  {current.sessionId ? <span>session {current.sessionId}</span> : null}
                  {preview.targetPath ? <span>path {preview.targetPath}</span> : null}
                </div>
              </div>
              <span className={`font-mono text-xs text-vp-muted ${wideOnly}`}>{current.id}</span>
            </div>
            <div className={`mt-3 ${wideOnly}`}>
              <div className="mb-1 text-xs text-vp-muted">
                {previewLabel(preview.kind)}
              </div>
              <pre className="vp-scroll max-h-48 overflow-auto rounded-lg border border-vp-border/80 bg-vp-void/70 p-3 font-mono text-xs leading-5 text-vp-muted">
                {shown}
              </pre>
              {preview.truncated ? (
                <button
                  type="button"
                  onClick={() => setExpanded((value) => !value)}
                  className="vp-button-ghost mt-2 cursor-pointer rounded-lg px-2.5 py-1 text-xs font-medium"
                >
                  {expanded
                    ? "Collapse preview"
                    : `Expand preview (${preview.hiddenLineCount} more lines)`}
                </button>
              ) : null}
            </div>
            <div className="mt-3 flex items-center justify-end gap-2">
              {compact ? (
                <button
                  type="button"
                  aria-expanded={details}
                  onClick={() => setDetails((value) => !value)}
                  className="vp-button-ghost mr-auto cursor-pointer rounded-lg px-3 py-2 text-xs font-medium lg:hidden"
                >
                  {details ? "Hide details" : "Details"}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => onRespond(current.id, false)}
                className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium"
              >
                <IconX className="h-3.5 w-3.5" /> Deny
              </button>
              <button
                type="button"
                onClick={() => onRespond(current.id, true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-vp-verified/50 bg-vp-verified/15 px-3 py-2 text-xs font-semibold text-vp-verified transition hover:bg-vp-verified/25"
              >
                <IconCheck className="h-3.5 w-3.5" /> Approve
              </button>
            </div>
          </div>
          {approvals.length > 1 ? (
            <p className="px-1 text-xs text-vp-muted">
              {approvals.length - 1} more approval{approvals.length - 1 === 1 ? "" : "s"} queued
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
