import { blockedCapability } from "./approvalPreview.js";

/** One action an operator can try against the current policy. */
export interface PolicyTestAction {
  id: string;
  label: string;
  toolName: string;
  capability: string;
  /** The argument that the policy checks, when the action has one. */
  arg?: { name: string; label: string; sample: string };
}

export const POLICY_TEST_ACTIONS: readonly PolicyTestAction[] = [
  {
    id: "read",
    label: "Read a file",
    toolName: "fs_read",
    capability: "filesystem.readWorkspace",
    arg: { name: "path", label: "File path", sample: "README.md" },
  },
  {
    id: "write",
    label: "Edit a file",
    toolName: "fs_write",
    capability: "filesystem.writeWorkspace",
    arg: { name: "path", label: "File path", sample: "notes.txt" },
  },
  {
    id: "delete",
    label: "Delete a file",
    toolName: "fs_delete",
    capability: "filesystem.deleteWorkspace",
    arg: { name: "path", label: "File path", sample: "draft.txt" },
  },
  {
    id: "command",
    label: "Run a command",
    toolName: "shell_exec",
    capability: "shell.localExec",
    arg: { name: "command", label: "Command", sample: "ls -la" },
  },
  {
    id: "fetch",
    label: "Fetch a web page",
    toolName: "web_fetch",
    capability: "network.outboundHttp",
    arg: { name: "url", label: "Address", sample: "https://example.com/" },
  },
  {
    id: "browse",
    label: "Open a page in the browser",
    toolName: "browser_navigate",
    capability: "browser.automation",
    arg: { name: "url", label: "Address", sample: "https://example.com/" },
  },
  {
    id: "schedule",
    label: "Create a scheduled job",
    toolName: "cron_create",
    capability: "scheduler.cronWrite",
  },
  {
    id: "subagent",
    label: "Start a subagent",
    toolName: "subagent_spawn",
    capability: "subagents.spawn",
  },
  {
    id: "memory",
    label: "Save a memory note",
    toolName: "memory_write",
    capability: "memory.autoPersist",
  },
  {
    id: "push",
    label: "Push a branch to a remote",
    toolName: "vcs.remotePush",
    capability: "vcs.remotePush",
  },
  {
    id: "send",
    label: "Send to an external channel",
    toolName: "channels.send",
    capability: "channels.externalSend",
  },
];

export interface PolicyVerdict {
  action: "allow" | "block" | "require_approval";
  blockedBy?: { code: string; reason: string };
  approval?: { summary: string; riskLevel: string };
}

export function policyTestParams(
  action: PolicyTestAction,
  value: string
): Record<string, unknown> {
  return {
    toolName: action.toolName,
    requiredCapability: action.capability,
    args: action.arg ? { [action.arg.name]: value } : {},
  };
}

export interface PolicyOutcome {
  tone: "success" | "attention" | "danger";
  title: string;
  detail: string;
  /** The control to change, when a capability decided the result. */
  capability?: string;
}

export function describeVerdict(verdict: PolicyVerdict, action: PolicyTestAction): PolicyOutcome {
  switch (verdict.action) {
    case "allow":
      return {
        tone: "success",
        title: "Allowed",
        detail: "The agent could do this without asking you.",
        capability: action.capability,
      };
    case "require_approval":
      return {
        tone: "attention",
        title: "Asks you first",
        detail: "The agent would stop and wait until you approve or deny it.",
        capability: action.capability,
      };
    case "block": {
      const { code = "", reason = "The policy refused it." } = verdict.blockedBy ?? {};
      return {
        tone: "danger",
        title: "Blocked",
        detail: reason,
        ...(code === "CAPABILITY_DISABLED"
          ? { capability: blockedCapability({ toolName: action.toolName, reason }) }
          : {}),
      };
    }
    default: {
      const exhaustive: never = verdict.action;
      return exhaustive;
    }
  }
}
