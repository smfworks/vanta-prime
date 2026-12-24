import type { Bot } from "./botStore.js";
export function status(b: Bot) {
  return b.active.length
    ? "working"
    : b.status === "active" && b.latest?.status === "failed"
      ? "failed"
      : b.status;
}
export function matches(b: Bot, q: string, filter = "") {
  return (
    (!filter || status(b) === filter || filter === b.status) &&
    [b.name, b.botId, b.identity.role, ...b.identity.tags, status(b)]
      .join(" ")
      .toLowerCase()
      .includes(q.trim().toLowerCase())
  );
}
