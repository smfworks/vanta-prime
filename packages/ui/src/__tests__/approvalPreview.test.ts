import { describe, expect, it } from "vitest";
import {
  approvalCapability,
  approvalSentence,
  blockedCapability,
  capabilityForTool,
  expiryStatus,
  formatApprovalPreview,
  truncatePreview,
} from "../approvalPreview.js";
import { addApproval, closeApproval, pendingApprovals, syncApprovals } from "../approvalQueue.js";
import { diffStats, parseDiff } from "../diffLines.js";
import type { ApprovalRecord } from "../types.js";

describe("approval preview formatter", () => {
  it("maps tool names to capability selectors", () => {
    expect(capabilityForTool("fs_read")).toBe("filesystem.readWorkspace");
    expect(capabilityForTool("fs_write")).toBe("filesystem.writeWorkspace");
    expect(capabilityForTool("fs_delete")).toBe("filesystem.deleteWorkspace");
    expect(capabilityForTool("shell_exec")).toBe("shell.localExec");
    expect(capabilityForTool("web_fetch")).toBe("network.outboundHttp");
    expect(capabilityForTool("browser_navigate")).toBe("browser.automation");
    expect(capabilityForTool("skill_write")).toBe("skills.selfModify");
    expect(capabilityForTool("cron_create")).toBe("scheduler.cronWrite");
    expect(capabilityForTool("unknown_tool")).toBe("unknown");
  });

  it("renders a file-write preview with target path and proposed content", () => {
    const preview = formatApprovalPreview({
      toolName: "fs_write",
      args: {
        path: "notes/draft.txt",
        content: "alpha line\nbeta line\ngamma line",
      },
      diffPreview: "--- a/notes/draft.txt\n+++ b/notes/draft.txt\n@@ -1,1 +1,3 @@\n-old\n+alpha line\n+beta line\n+gamma line",
    });

    expect(preview.kind).toBe("diff");
    expect(preview.targetPath).toBe("notes/draft.txt");
    expect(preview.body).toContain("notes/draft.txt");
    expect(preview.body).toContain("+alpha line");
    expect(preview.truncated).toBe(false);
  });

  it("falls back to proposed content when a write has no unified diff", () => {
    const preview = formatApprovalPreview({
      toolName: "fs_write",
      args: { path: "out.txt", content: "proposed body" },
    });
    expect(preview.kind).toBe("content");
    expect(preview.targetPath).toBe("out.txt");
    expect(preview.body).toContain("proposed body");
  });

  it("renders a formatted command preview for shell calls", () => {
    const preview = formatApprovalPreview({
      toolName: "shell_exec",
      args: { command: "ls -la", cwd: "." },
    });
    expect(preview.kind).toBe("command");
    expect(preview.body).toContain("ls -la");
    expect(preview.body).toContain("cwd");
  });

  it("renders a structured argument preview for other tool calls", () => {
    const preview = formatApprovalPreview({
      toolName: "fs_read",
      args: { path: "notes.txt" },
    });
    expect(preview.kind).toBe("args");
    expect(preview.targetPath).toBe("notes.txt");
    expect(preview.body).toContain("notes.txt");
  });

  it("truncates long previews and reports the hidden remainder", () => {
    const long = Array.from({ length: 40 }, (_, index) => `line-${index}`).join("\n");
    const truncated = truncatePreview(long, 8);
    expect(truncated.truncated).toBe(true);
    expect(truncated.visible.split("\n")).toHaveLength(8);
    expect(truncated.hiddenLineCount).toBe(32);
    expect(truncatePreview("short", 8).truncated).toBe(false);
  });
});

describe("approval sentence", () => {
  const sentence = (toolName: string, args: Record<string, unknown> = {}, source?: string) =>
    approvalSentence({ toolName, args, source });

  it("says in plain English what is about to happen", () => {
    expect(sentence("fs_write", { path: "src/app.ts" })).toBe(
      "The agent wants to edit src/app.ts."
    );
    expect(sentence("shell_exec", { command: "npm test" })).toBe("The agent wants to run npm test.");
    expect(sentence("fs_delete", { path: "old.txt" }, "cron.execute")).toBe(
      "A scheduled job wants to delete old.txt."
    );
    expect(sentence("vcs.remotePush")).toBe(
      "A gateway request wants to push commits to a remote repository."
    );
    expect(sentence("plugin_tool")).toBe("The agent wants to use the tool plugin_tool.");
  });

  it("does not hide part of a long command or let text disguise itself", () => {
    expect(sentence("shell_exec", { command: `echo ${"a".repeat(200)}; rm -r build` })).toBe(
      "The agent wants to run a command."
    );
    expect(sentence("shell_exec", { command: "ls\nrm -r build" })).toBe(
      "The agent wants to run a command."
    );
    expect(sentence("fs_write", { path: "a\u202etxt.exe" })).toContain("a\\u202etxt.exe");
  });
});

describe("approval capability", () => {
  it("prefers what the gateway sent and falls back to the local map", () => {
    expect(approvalCapability({ toolName: "fs_read", capability: "custom.reader" })).toBe(
      "custom.reader"
    );
    expect(approvalCapability({ toolName: "vcs.remotePush", capability: "vcs.remotePush" })).toBe(
      "vcs.remotePush"
    );
    expect(approvalCapability({ toolName: "fs_read" })).toBe("filesystem.readWorkspace");
    expect(approvalCapability({ toolName: "mystery" })).toBe("unknown");
  });

  it("finds the control that explains a blocked tool", () => {
    const reason = "Capability 'network.outboundHttp' is OFF by default.";
    expect(blockedCapability({ toolName: "plugin_tool", reason })).toBe("network.outboundHttp");
    expect(blockedCapability({ toolName: "shell_exec", reason: "Refused." })).toBe("shell.localExec");
    expect(blockedCapability({ toolName: "plugin_tool", reason: "Refused." })).toBeUndefined();
  });
});

describe("approval content", () => {
  it("shows masked values exactly as the gateway sent them", () => {
    const { body } = formatApprovalPreview({
      toolName: "shell_exec",
      args: { command: "deploy --key [REDACTED]", token: "[REDACTED]" },
    });
    expect(body).toBe("$ deploy --key [REDACTED]\ntoken: [REDACTED]");
  });

  it("still shows the content when the gateway could not build a diff", () => {
    const preview = formatApprovalPreview({
      toolName: "fs_write",
      args: { path: "big.txt", content: "new body" },
      diffPreview: "Diff preview unavailable: existing file is larger than 256 KB.",
    });
    expect(preview.kind).toBe("content");
    expect(preview.note).toMatch(/larger than 256 KB/);
    expect(preview.body).toContain("new body");
  });

  it("tells additions and removals apart, even when they look like file headers", () => {
    const lines = parseDiff(
      "--- a/q.sql\n+++ b/q.sql\n@@ -1,3 +1,3 @@\n keep\n--- old comment\n+++ counter\n"
    );
    expect(lines.map((line) => [line.kind, line.text])).toEqual([
      ["meta", "--- a/q.sql"],
      ["meta", "+++ b/q.sql"],
      ["hunk", "@@ -1,3 +1,3 @@"],
      ["context", "keep"],
      ["remove", "-- old comment"],
      ["add", "++ counter"],
    ]);
    expect(diffStats(lines)).toEqual({ added: 1, removed: 1 });
  });
});

describe("approval expiry", () => {
  const now = Date.parse("2026-01-01T00:00:00.000Z");

  it("counts down and then closes", () => {
    expect(expiryStatus("2026-01-01T00:04:12.000Z", now)).toEqual({
      expired: false,
      soon: false,
      label: "Expires in 4m 12s",
    });
    expect(expiryStatus("2026-01-01T00:00:09.200Z", now)).toMatchObject({
      soon: true,
      label: "Expires in 10s",
    });
    expect(expiryStatus("2026-01-01T00:00:00.000Z", now)?.expired).toBe(true);
    expect(expiryStatus(undefined, now)).toBeNull();
    expect(expiryStatus("not a date", now)).toBeNull();
  });
});

describe("approval queue", () => {
  const record = (id: string): ApprovalRecord => ({
    id,
    toolName: "fs_read",
    args: {},
    summary: "",
    riskLevel: "medium",
    status: "pending",
  });

  it("keeps an answered request in place, so the next one does not move under the pointer", () => {
    const items = [record("a"), record("b")].reduce(addApproval, [] as ApprovalRecord[]);
    const closed = closeApproval(items, "a", "approved");
    expect(closed.map((item) => [item.id, item.status])).toEqual([
      ["a", "approved"],
      ["b", "pending"],
    ]);
    expect(pendingApprovals(closed).map((item) => item.id)).toEqual(["b"]);
    // The first outcome stands, and a repeated event does not reopen it.
    expect(closeApproval(closed, "a", "denied")[0]?.status).toBe("approved");
    expect(addApproval(closed, record("a"))[0]?.status).toBe("approved");
  });

  it("closes requests that a fresh list no longer contains", () => {
    const synced = syncApprovals([record("a"), record("b")], [record("b"), record("c")]);
    expect(synced.map((item) => [item.id, item.status])).toEqual([
      ["a", "closed"],
      ["b", "pending"],
      ["c", "pending"],
    ]);
  });

  it("keeps a limited number of closed requests", () => {
    let items = Array.from({ length: 30 }, (_, index) => record(`r${index}`));
    for (const { id } of [...items].slice(0, 29)) items = closeApproval(items, id, "denied");
    expect(items).toHaveLength(21);
    expect(items.at(-1)?.id).toBe("r29");
  });
});
