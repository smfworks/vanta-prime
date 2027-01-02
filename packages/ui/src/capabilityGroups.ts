export interface CapabilityMetaLike {
  key: string;
  label: string;
  description: string;
  risk: "low" | "medium" | "high";
  defaultApproval: "ask" | "allow";
}

export interface CapabilityGroupDef {
  id: string;
  title: string;
  kicker: string;
  keys: readonly string[];
}

export interface CapabilityGroup<T extends CapabilityMetaLike = CapabilityMetaLike> {
  id: string;
  title: string;
  kicker: string;
  capabilities: T[];
}

export const CAPABILITY_GROUPS: readonly CapabilityGroupDef[] = [
  {
    id: "files",
    title: "Files",
    kicker: "What the agent can do inside your workspace folder",
    keys: ["filesystem.readWorkspace", "filesystem.writeWorkspace", "filesystem.deleteWorkspace"],
  },
  {
    id: "commands",
    title: "Commands",
    kicker: "Where the agent can run programs",
    keys: ["shell.localExec", "backends.docker", "backends.ssh"],
  },
  {
    id: "web",
    title: "Web",
    kicker: "What the agent can reach on the network",
    keys: ["network.outboundHttp", "browser.automation"],
  },
  {
    id: "automation",
    title: "Automation",
    kicker: "Work that continues without you",
    keys: ["scheduler.cronWrite", "subagents.spawn"],
  },
  {
    id: "memory",
    title: "Memory",
    kicker: "What the agent keeps and learns between conversations",
    keys: ["memory.autoPersist", "skills.selfModify"],
  },
  {
    id: "integrations",
    title: "Integrations",
    kicker: "Git, messaging, media and editors",
    keys: [
      "vcs.local",
      "vcs.remotePush",
      "channels.externalSend",
      "media.generate",
      "acp.remoteTransport",
      "desk.observe",
      "desk.control",
    ],
  },
];

export interface CapabilityHelp {
  /** One plain sentence. */
  summary: string;
  /** Completes "For example, …". */
  example: string;
}

const CAPABILITY_HELP: Record<string, CapabilityHelp> = {
  "filesystem.readWorkspace": {
    summary: "The agent can read files in your workspace folder.",
    example: "open README.md to summarise it",
  },
  "filesystem.writeWorkspace": {
    summary: "The agent can create and change files in your workspace folder.",
    example: "fix a typo in docs/guide.md",
  },
  "filesystem.deleteWorkspace": {
    summary: "The agent can delete single files in your workspace folder, but never whole folders.",
    example: "remove an old draft.txt",
  },
  "shell.localExec": {
    summary: "The agent can run commands on this computer.",
    example: "run your test suite",
  },
  "backends.docker": {
    summary: "The agent can start Docker containers and run work inside them.",
    example: "try a script in a throwaway container",
  },
  "backends.ssh": {
    summary: "The agent can run commands and move files on remote computers you registered.",
    example: "check disk space on a registered server",
  },
  "network.outboundHttp": {
    summary: "The agent can fetch web pages and call web services.",
    example: "read a page of online documentation",
  },
  "browser.automation": {
    summary: "The agent can open web pages you allowlisted and click or type in them.",
    example: "fill in a search form",
  },
  "scheduler.cronWrite": {
    summary: "The agent can create, change and delete scheduled jobs.",
    example: "set up a report for every Monday morning",
  },
  "subagents.spawn": {
    summary: "The agent can hand parts of a task to helper agents.",
    example: "ask a helper to review a draft",
  },
  "memory.autoPersist": {
    summary: "The agent can save notes that later conversations will read.",
    example: "remember that you prefer short summaries",
  },
  "skills.selfModify": {
    summary: "The agent can create and change its own skill files.",
    example: "save a checklist it can reuse",
  },
  "vcs.local": {
    summary: "The agent can create and commit to separate Git worktrees, leaving your checkout alone.",
    example: "prepare a change on its own branch",
  },
  "vcs.remotePush": {
    summary: "The agent can push a branch to a remote Git repository.",
    example: "publish a finished branch for review",
  },
  "channels.externalSend": {
    summary: "The agent can send messages and reports to channels outside this console.",
    example: "post a summary to a team chat",
  },
  "media.generate": {
    summary: "The agent can create images, audio or video with a media provider you configured.",
    example: "draw an illustration for a post",
  },
  "desk.observe": {
    summary: "The agent can see your desktop through Vanta Desk.",
    example: "check which window is open",
  },
  "desk.control": {
    summary: "The agent can ask to click, type and switch windows through Vanta Desk, and you approve each action.",
    example: "press the Save button in an editor",
  },
  "acp.remoteTransport": {
    summary: "Editors on other computers can connect to the agent over the network.",
    example: "use the agent from an editor on your laptop",
  },
};

export function capabilityHelp(cap: { key: string; description: string }): CapabilityHelp {
  return CAPABILITY_HELP[cap.key] ?? { summary: cap.description, example: "" };
}

export type CapabilityMode = "off" | "ask" | "allow";

export const MODE_LABELS: Record<CapabilityMode, string> = {
  off: "Off",
  ask: "Ask me",
  allow: "Allow",
};

export interface CapabilityStateLike {
  enabled: boolean;
  approval?: "ask" | "allow";
}

/** What the policy really does, so a stored "allow" the policy ignores still reads as "ask". */
export function capabilityMode(key: string, state: CapabilityStateLike | undefined): CapabilityMode {
  if (!state?.enabled) return "off";
  return state.approval === "allow" && canAlwaysAllow(key) ? "allow" : "ask";
}

export function modePatch(mode: CapabilityMode): { enabled: boolean; approval?: "ask" | "allow" } {
  return mode === "off" ? { enabled: false } : { enabled: true, approval: mode };
}

export function availableModes(key: string): CapabilityMode[] {
  return canAlwaysAllow(key) ? ["off", "ask", "allow"] : ["off", "ask"];
}

export interface PosturePresetLike {
  label: string;
  regulatoryEnabled: boolean;
  capabilities: Record<string, CapabilityStateLike>;
}

interface PostureSettingsLike {
  capabilities: Record<string, CapabilityStateLike>;
  regulatory: { enabled: boolean };
}

export interface ModeChange {
  key: string;
  from: CapabilityMode;
  to: CapabilityMode;
}

export interface PostureChanges {
  capabilities: ModeChange[];
  /** Null when the preset leaves Regulatory Mode as it is. */
  regulatory: { from: boolean; to: boolean } | null;
}

/** Everything that applying the preset would change, and nothing that stays the same. */
export function postureChanges(
  settings: PostureSettingsLike,
  preset: PosturePresetLike
): PostureChanges {
  const capabilities: ModeChange[] = [];
  for (const [key, next] of Object.entries(preset.capabilities)) {
    const from = capabilityMode(key, settings.capabilities[key]);
    const to = capabilityMode(key, next);
    if (from !== to) capabilities.push({ key, from, to });
  }
  const from = settings.regulatory.enabled;
  const to = preset.regulatoryEnabled;
  return { capabilities, regulatory: from === to ? null : { from, to } };
}

/** Undefined means the current settings are custom. */
export function matchingPreset<T extends PosturePresetLike>(
  settings: PostureSettingsLike,
  presets: readonly T[]
): T | undefined {
  return presets.find((preset) => {
    const changes = postureChanges(settings, preset);
    if (changes.capabilities.length > 0 || changes.regulatory) return false;
    // A capability the preset does not know about must be off as well.
    return Object.entries(settings.capabilities).every(
      ([key, state]) => !state.enabled || key in preset.capabilities
    );
  });
}

export function groupCapabilities<T extends CapabilityMetaLike>(
  capabilities: readonly T[]
): CapabilityGroup<T>[] {
  const remaining = new Map(capabilities.map((cap) => [cap.key, cap]));
  const grouped: CapabilityGroup<T>[] = [];

  for (const group of CAPABILITY_GROUPS) {
    const members: T[] = [];
    for (const key of group.keys) {
      const cap = remaining.get(key);
      if (!cap) continue;
      members.push(cap);
      remaining.delete(key);
    }
    if (members.length > 0) {
      grouped.push({
        id: group.id,
        title: group.title,
        kicker: group.kicker,
        capabilities: members,
      });
    }
  }

  if (remaining.size > 0) {
    grouped.push({
      id: "other",
      title: "Other capabilities",
      kicker: "Not yet described by this console",
      capabilities: [...remaining.values()],
    });
  }

  return grouped;
}

/** Policy requires a human decision for every remote push, so "allow" is never offered. */
export function canAlwaysAllow(key: string): boolean {
  return key !== "vcs.remotePush";
}
