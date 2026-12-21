import type { SnapshotShape } from "../types.js";
import { IconFolder, IconRefresh } from "./icons.js";
import { SectionTitle } from "./primitives.js";

export function SnapshotsPanel({
  snapshots,
  onRefresh,
  onRestore,
}: {
  snapshots: SnapshotShape[];
  onRefresh: () => void;
  onRestore: (id: string) => void;
}) {
  return (
    <section id="snapshots" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconFolder />}
          kicker="Provenance rollback"
          title="Snapshots"
          meta={`${snapshots.length} recorded`}
        />
        <button
          type="button"
          onClick={onRefresh}
          className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
        >
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>
      <div className="vp-scroll max-h-[320px] overflow-y-auto p-5">
        {snapshots.length === 0 ? (
          <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
            <div className="text-xs font-medium text-vp-text">No snapshots recorded</div>
            <div className="mt-1 text-[11px] text-vp-muted">
              Workspace writes record content-addressed before/after snapshots for operator restore.
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {snapshots.map((snapshot) => (
              <div
                key={snapshot.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-vp-border/80 bg-vp-void/35 p-3"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-vp-text">
                    {snapshot.path}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9px] text-vp-muted/80">
                    <span>{snapshot.toolName}</span>
                    <span className="text-vp-border">/</span>
                    <span>{snapshot.createdAt.replace("T", " ").slice(0, 19)}</span>
                    {snapshot.proposalId && (
                      <>
                        <span className="text-vp-border">/</span>
                        <span>proposal {snapshot.proposalId.slice(0, 8)}</span>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onRestore(snapshot.id)}
                  className="vp-button-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-[10px] font-medium"
                >
                  Restore
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
