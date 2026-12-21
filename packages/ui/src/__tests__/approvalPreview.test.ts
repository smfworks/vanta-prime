import { describe, expect, it } from "vitest";
import {
  capabilityForTool,
  formatApprovalPreview,
  truncatePreview,
} from "../approvalPreview.js";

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
