import { approvalSentence } from "../approvalPreview.js";
import type { ApprovalRecord } from "../types.js";
import { IconAlert } from "./icons.js";

/** A one-line pointer to requests whose full card is not on screen. */
export function ApprovalBanner({ approvals }: { approvals: ApprovalRecord[] }) {
  const first = approvals[0];
  if (!first) return null;
  const count = approvals.length;
  return (
    <div
      id="approval-banner"
      className="border-b border-vp-warn/40 bg-vp-warn/10 px-4 py-2 sm:px-6"
    >
      <div className="mx-auto flex max-w-[1352px] items-center justify-between gap-3 text-sm">
        <p className="flex min-w-0 items-center gap-2">
          <IconAlert className="h-4 w-4 shrink-0 text-vp-warn" />
          <span className="shrink-0 font-semibold text-vp-warn">
            {count} approval{count === 1 ? "" : "s"} waiting
          </span>
          <span className="hidden truncate text-vp-muted sm:inline">{approvalSentence(first)}</span>
        </p>
        <a
          href="#/activity/approvals"
          className="vp-button-ghost shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium"
        >
          Review
        </a>
      </div>
    </div>
  );
}
