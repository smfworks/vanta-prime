import type { SnapshotShape } from "../types.js";
import { snapshotReason } from "./activity/confirmations.js";
import { IconFolder, IconRefresh } from "./icons.js";
import { Button, EmptyState, SectionTitle, Timestamp } from "./primitives.js";

export function SnapshotsPanel({
  snapshots,
  restoreBlocked,
  onRefresh,
  onRestore,
}: {
  snapshots: SnapshotShape[];
  /** Why the gateway would refuse a restore right now, or null. */
  restoreBlocked: string | null;
  onRefresh: () => void;
  /** Asks for confirmation first. */
  onRestore: (id: string) => void;
}) {
  return (
    <section id="snapshots" className="vp-panel overflow-hidden rounded-[10px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border px-5 py-4">
        <SectionTitle
          icon={<IconFolder />}
          kicker="Each file's content from before the agent changed it"
          title="Recovery snapshots"
          meta={`${snapshots.length} recorded`}
        />
        <Button size="sm" onClick={onRefresh}>
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </Button>
      </div>
      <div className="space-y-3 p-4 sm:p-5">
        {restoreBlocked && snapshots.length > 0 ? (
          <p
            id="restore-blocked"
            className="rounded-[10px] border border-vp-warn/40 bg-vp-warn/10 px-4 py-3 text-sm"
          >
            {restoreBlocked}
          </p>
        ) : null}
        {snapshots.length === 0 ? (
          <EmptyState title="No snapshots recorded">
            When the agent changes a file, the earlier content is saved here so you can restore it.
          </EmptyState>
        ) : (
          <ul className="space-y-2">
            {snapshots.map((snapshot) => (
              <li
                key={snapshot.id}
                data-snapshot={snapshot.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-[10px] border border-vp-border px-4 py-3"
              >
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p className="text-sm font-medium">{snapshot.path}</p>
                  <p className="text-sm text-vp-muted">
                    {snapshotReason(snapshot)}, <Timestamp value={snapshot.createdAt} />
                  </p>
                  <details className="mt-1 text-xs text-vp-muted">
                    <summary className="cursor-pointer">Details</summary>
                    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                      {[
                        ["Snapshot", snapshot.id],
                        ["Session", snapshot.sessionId],
                        ["Proposal", snapshot.proposalId ?? "None"],
                        ["Before", snapshot.beforeSha256 ?? "The file did not exist"],
                        ["After", snapshot.afterSha256 ?? "The file was deleted"],
                        ["Evidence", snapshot.evidenceSha256],
                      ].map(([label, value]) => (
                        <div key={label} className="contents">
                          <dt>{label}</dt>
                          <dd className="min-w-0 font-mono">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                </div>
                <Button
                  size="sm"
                  disabled={restoreBlocked !== null}
                  aria-describedby={restoreBlocked ? "restore-blocked" : undefined}
                  onClick={() => onRestore(snapshot.id)}
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
