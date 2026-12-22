import type { ApprovalRecord } from "./types.js";

/**
 * Answered requests stay in the list, marked closed, so the inbox does not
 * shift under the pointer and put another request where a button just was.
 */
const MAX_CLOSED = 20;

export function isPending(approval: ApprovalRecord): boolean {
  return approval.status === undefined || approval.status === "pending";
}

export function pendingApprovals(items: readonly ApprovalRecord[]): ApprovalRecord[] {
  return items.filter(isPending);
}

function trimClosed(items: ApprovalRecord[]): ApprovalRecord[] {
  let excess = items.filter((item) => !isPending(item)).length - MAX_CLOSED;
  return excess <= 0 ? items : items.filter((item) => isPending(item) || excess-- <= 0);
}

export function addApproval(
  items: readonly ApprovalRecord[],
  next: ApprovalRecord
): ApprovalRecord[] {
  return items.some((item) => item.id === next.id) ? [...items] : [...items, next];
}

export function closeApproval(
  items: readonly ApprovalRecord[],
  id: string,
  status: string
): ApprovalRecord[] {
  return trimClosed(
    items.map((item) => (item.id === id && isPending(item) ? { ...item, status } : item))
  );
}

/** Applies a fresh server list. Anything it no longer contains was answered while we were away. */
export function syncApprovals(
  items: readonly ApprovalRecord[],
  listed: readonly ApprovalRecord[]
): ApprovalRecord[] {
  const live = new Map(listed.map((item) => [item.id, item]));
  const kept = items.map((item) => {
    const current = live.get(item.id);
    live.delete(item.id);
    return current ?? (isPending(item) ? { ...item, status: "closed" } : item);
  });
  return trimClosed([...kept, ...live.values()]);
}

/** Null while the request can still be answered. */
export function closedLabel(status: string | undefined): string | null {
  switch (status) {
    case undefined:
    case "pending":
      return null;
    case "approved":
      return "Approved once";
    case "denied":
      return "Denied";
    case "expired":
      return "Expired";
    case "cancelled":
      return "Cancelled";
    default:
      return "No longer waiting";
  }
}
