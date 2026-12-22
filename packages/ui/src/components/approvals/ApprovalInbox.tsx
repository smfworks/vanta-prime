import { isPending } from "../../approvalQueue.js";
import type { ApprovalRecord } from "../../types.js";
import { IconAlert } from "../icons.js";
import { Button, EmptyState, SectionTitle } from "../primitives.js";
import { ApprovalCard } from "./ApprovalCard.js";

/** Every request from every session, oldest first. */
export function ApprovalInbox({
  approvals,
  responding,
  onRespond,
  onClearClosed,
}: {
  /** Includes requests that closed while the inbox was open; they stay in place. */
  approvals: ApprovalRecord[];
  responding: ReadonlySet<string>;
  onRespond: (id: string, approved: boolean) => void;
  onClearClosed: () => void;
}) {
  const pending = approvals.filter(isPending).length;
  if (approvals.length === 0) {
    return (
      <EmptyState title="Nothing is waiting for you">
        When an agent needs permission, the request appears here and in its conversation.
      </EmptyState>
    );
  }
  return (
    <section id="approval-inbox" aria-label="Approvals inbox" className="max-w-[860px] space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SectionTitle
          icon={<IconAlert />}
          kicker="Each approval covers one action. The next one asks again."
          title="Approvals"
          meta={`${pending} waiting`}
          tone={pending > 0 ? "warn" : "electric"}
        />
        {pending < approvals.length ? (
          <Button size="sm" onClick={onClearClosed}>
            Clear answered
          </Button>
        ) : null}
      </div>
      {approvals.map((approval) => (
        <ApprovalCard
          key={approval.id}
          approval={approval}
          responding={responding.has(approval.id)}
          onRespond={onRespond}
        />
      ))}
    </section>
  );
}
