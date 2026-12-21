export type ApprovalPreviewKind = "diff" | "content" | "command" | "args";

export interface ApprovalPreviewInput {
  toolName: string;
  args: Record<string, unknown>;
  diffPreview?: string;
}

export interface ApprovalPreview {
  kind: ApprovalPreviewKind;
  targetPath?: string;
  body: string;
  truncated: boolean;
  hiddenLineCount: number;
}

export interface TruncatedPreview {
  visible: string;
  truncated: boolean;
  hiddenLineCount: number;
}

const TOOL_CAPABILITIES: Record<string, string> = {
  fs_read: "filesystem.readWorkspace",
  fs_write: "filesystem.writeWorkspace",
  fs_delete: "filesystem.deleteWorkspace",
  shell_exec: "shell.localExec",
  web_fetch: "network.outboundHttp",
  browser_navigate: "browser.automation",
  browser_click: "browser.automation",
  browser_type: "browser.automation",
  browser_page_text: "browser.automation",
  browser_screenshot: "browser.automation",
  subagent_spawn: "subagents.spawn",
  memory_write: "memory.autoPersist",
  skill_write: "skills.selfModify",
  skill_create: "skills.selfModify",
  skill_refine: "skills.selfModify",
  skill_list: "filesystem.readWorkspace",
  skill_load: "filesystem.readWorkspace",
  skill_resource_read: "filesystem.readWorkspace",
  cron_create: "scheduler.cronWrite",
  cron_delete: "scheduler.cronWrite",
  backend_docker: "backends.docker",
  backend_ssh: "backends.ssh",
  media_generate: "media.generate",
  "media.generate": "media.generate",
};

const WRITE_TOOLS = new Set([
  "fs_write",
  "fs_delete",
  "skill_write",
  "skill_create",
  "skill_refine",
  "memory_write",
]);

const DEFAULT_PREVIEW_LINES = 12;

export function capabilityForTool(toolName: string): string {
  return TOOL_CAPABILITIES[toolName] ?? "unknown";
}

export function truncatePreview(
  text: string,
  maxLines = DEFAULT_PREVIEW_LINES
): TruncatedPreview {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length <= maxLines) {
    return { visible: text, truncated: false, hiddenLineCount: 0 };
  }
  return {
    visible: lines.slice(0, maxLines).join("\n"),
    truncated: true,
    hiddenLineCount: lines.length - maxLines,
  };
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function formatArgs(args: Record<string, unknown>): string {
  return JSON.stringify(args, null, 2);
}

function withTruncation(
  kind: ApprovalPreviewKind,
  body: string,
  targetPath?: string
): ApprovalPreview {
  const truncated = truncatePreview(body);
  return {
    kind,
    targetPath,
    body,
    truncated: truncated.truncated,
    hiddenLineCount: truncated.hiddenLineCount,
  };
}

export function formatApprovalPreview(input: ApprovalPreviewInput): ApprovalPreview {
  const targetPath =
    stringArg(input.args, "path") ??
    stringArg(input.args, "cwd") ??
    stringArg(input.args, "url");

  if (input.diffPreview && input.diffPreview.trim()) {
    return withTruncation("diff", input.diffPreview, targetPath);
  }

  if (WRITE_TOOLS.has(input.toolName)) {
    const content =
      stringArg(input.args, "content") ??
      stringArg(input.args, "body") ??
      stringArg(input.args, "text");
    if (content) {
      const heading = targetPath ? `Target: ${targetPath}\n` : "";
      return withTruncation("content", `${heading}${content}`, targetPath);
    }
  }

  const command = stringArg(input.args, "command");
  if (input.toolName === "shell_exec" || command) {
    const lines = [
      command ? `$ ${command}` : "$ (command unavailable)",
      ...Object.entries(input.args)
        .filter(([key]) => key !== "command")
        .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`),
    ];
    return withTruncation("command", lines.join("\n"), targetPath);
  }

  return withTruncation("args", formatArgs(input.args), targetPath);
}
