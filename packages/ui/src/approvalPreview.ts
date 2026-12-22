export type ApprovalPreviewKind = "diff" | "content" | "command" | "args";

export interface ApprovalPreviewInput {
  toolName: string;
  args: Record<string, unknown>;
  diffPreview?: string;
  /** Sent by the gateway. The local map below is only a fallback. */
  capability?: string;
  source?: string;
}

export interface ApprovalPreview {
  kind: ApprovalPreviewKind;
  targetPath?: string;
  body: string;
  /** Why the gateway could not show a diff, or that nothing would change. */
  note?: string;
  truncated: boolean;
  hiddenLineCount: number;
}

export interface TruncatedPreview {
  visible: string;
  truncated: boolean;
  hiddenLineCount: number;
}

/** Fallback for records without a server-provided capability. */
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
/** A diff scrolls in place, so far more of it can be shown at once. */
const DIFF_PREVIEW_LINES = 120;
const MAX_SENTENCE_TARGET = 80;

export function capabilityForTool(toolName: string): string {
  return TOOL_CAPABILITIES[toolName] ?? "unknown";
}

export function approvalCapability(
  approval: Pick<ApprovalPreviewInput, "toolName" | "capability">
): string {
  return approval.capability || capabilityForTool(approval.toolName);
}

/**
 * The capability control that explains a blocked tool. The policy reason names
 * the exact selector, which matters for plugin tools the map cannot know.
 */
export function blockedCapability(blocked: {
  toolName: string;
  reason?: string;
  capability?: string;
}): string | undefined {
  const named = /Capability '([A-Za-z]+\.[A-Za-z]+)'/.exec(blocked.reason ?? "")?.[1];
  const found = blocked.capability || named || capabilityForTool(blocked.toolName);
  return found === "unknown" ? undefined : found;
}

/** Makes invisible and direction-changing characters visible, so text cannot disguise itself. */
export function revealHidden(text: string): string {
  return text.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

/** What each tool does, and the argument that names its target. */
const ACTIONS: Record<string, { verb: string; target?: string; without?: string }> = {
  fs_read: { verb: "read", target: "path", without: "read a file" },
  fs_write: { verb: "edit", target: "path", without: "edit a file" },
  fs_delete: { verb: "delete", target: "path", without: "delete a file" },
  shell_exec: { verb: "run", target: "command", without: "run a command" },
  web_fetch: { verb: "fetch", target: "url", without: "fetch a web page" },
  browser_navigate: { verb: "open", target: "url", without: "open a web page" },
  browser_click: { verb: "click", target: "selector", without: "click on a web page" },
  browser_type: { verb: "type into", target: "selector", without: "type into a web page" },
  browser_page_text: { verb: "read the open web page" },
  browser_screenshot: { verb: "take a screenshot of the open web page" },
  memory_write: { verb: "save a memory note" },
  media_generate: { verb: "generate media" },
  "media.generate": { verb: "generate media" },
  subagent_spawn: { verb: "start the subagent", target: "role", without: "start a subagent" },
  skill_write: { verb: "write the skill", target: "name", without: "write a skill" },
  skill_create: { verb: "create the skill", target: "name", without: "create a skill" },
  skill_refine: { verb: "change the skill", target: "name", without: "change a skill" },
  cron_create: { verb: "create the schedule", target: "name", without: "create a schedule" },
  "cron.create": { verb: "create the schedule", target: "name", without: "create a schedule" },
  cron_delete: { verb: "delete a schedule" },
  "cron.delete": { verb: "delete a schedule" },
  "cron.setEnabled": { verb: "turn a schedule on or off" },
  "cron.trigger": { verb: "run a schedule now" },
  "channels.send": { verb: "send a message to an external channel" },
  "sources.ingest": { verb: "add the source", target: "title", without: "add a source" },
  "sources.remove": { verb: "remove a source" },
  "vcs.remotePush": { verb: "push commits to a remote repository" },
};

function requesterPhrase(approval: ApprovalPreviewInput): string {
  if (approval.source === "cron.execute") return "A scheduled job";
  if (approval.source === "workflows.run") return "A workflow";
  // Agent tools use underscores. Dotted names are gateway methods, called by a person or client.
  return approval.toolName.includes(".") ? "A gateway request" : "The agent";
}

export interface ApprovalSentence {
  lead: string;
  /** Rendered as code, so it cannot be mistaken for part of the sentence. */
  target: string;
}

/** For example "The agent wants to edit" and "src/app.ts". */
export function approvalSentenceParts(approval: ApprovalPreviewInput): ApprovalSentence {
  const who = requesterPhrase(approval);
  const action = ACTIONS[approval.toolName];
  if (!action) return { lead: `${who} wants to use the tool`, target: revealHidden(approval.toolName) };
  const value = action.target ? stringArg(approval.args, action.target)?.trim() : undefined;
  // A long or multi-line target would hide its own ending; the preview shows it in full.
  if (!value || value.length > MAX_SENTENCE_TARGET || value.includes("\n")) {
    return { lead: `${who} wants to ${action.without ?? action.verb}`, target: "" };
  }
  return { lead: `${who} wants to ${action.verb}`, target: revealHidden(value) };
}

export function approvalSentence(approval: ApprovalPreviewInput): string {
  const { lead, target } = approvalSentenceParts(approval);
  return `${target ? `${lead} ${target}` : lead}.`;
}

export interface ExpiryStatus {
  expired: boolean;
  /** Less than 30 seconds left. */
  soon: boolean;
  label: string;
}

export function expiryStatus(expiresAt: string | undefined, now: number): ExpiryStatus | null {
  const end = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  if (Number.isNaN(end)) return null;
  const seconds = Math.ceil((end - now) / 1000);
  if (seconds <= 0) return { expired: true, soon: false, label: "Expired" };
  const minutes = Math.floor(seconds / 60);
  const left = minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
  return { expired: false, soon: seconds < 30, label: `Expires in ${left}` };
}

export function previewLines(kind: ApprovalPreviewKind): number {
  return kind === "diff" ? DIFF_PREVIEW_LINES : DEFAULT_PREVIEW_LINES;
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
  const truncated = truncatePreview(body, previewLines(kind));
  return {
    kind,
    targetPath,
    body,
    truncated: truncated.truncated,
    hiddenLineCount: truncated.hiddenLineCount,
  };
}

export function formatApprovalPreview(input: ApprovalPreviewInput): ApprovalPreview {
  // Without a hunk the gateway sent an explanation instead of a diff. Show it
  // beside the arguments rather than in place of them.
  if (input.diffPreview?.trim() && !/^@@ /m.test(input.diffPreview)) {
    const { diffPreview, ...rest } = input;
    return { ...formatApprovalPreview(rest), note: diffPreview.trim() };
  }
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
