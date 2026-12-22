import type { SnapshotShape } from "../../types.js";
import type { ConfirmRequest } from "../primitives.js";
import { Timestamp } from "../primitives.js";

/** Shows the exact id of the item a confirmation is about. */
export function NamedItem({ label, id }: { label: string; id: string }) {
  return (
    <p className="[overflow-wrap:anywhere]">
      <span className="text-vp-muted">{label}</span>{" "}
      <span className="font-mono text-xs">{id}</span>
    </p>
  );
}

/** Why a snapshot exists, in place of an internal method name. */
export function snapshotReason(snapshot: SnapshotShape): string {
  switch (snapshot.toolName) {
    case "improve.promotions.promote":
      return "Saved before an improvement was approved";
    case "improve.promotions.noChange":
      return "Saved when an improvement was closed without a change";
    default:
      return `Saved before ${snapshot.toolName} changed the file`;
  }
}

export function restoreRequest(snapshot: SnapshotShape, onConfirm: () => void): ConfirmRequest {
  return {
    title: "Restore this snapshot?",
    body:
      snapshot.beforeSha256 === null
        ? `${snapshot.path} did not exist before this change, so restoring deletes it.`
        : `${snapshot.path} goes back to its content before the recorded change. Its current content is replaced.`,
    details: (
      <div className="space-y-1">
        <NamedItem label="Snapshot" id={snapshot.id} />
        <p>
          <span className="text-vp-muted">{snapshotReason(snapshot)},</span>{" "}
          <Timestamp value={snapshot.createdAt} />
        </p>
      </div>
    ),
    confirmLabel: "Restore",
    onConfirm,
  };
}
