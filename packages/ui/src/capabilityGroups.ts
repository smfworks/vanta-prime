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
    id: "workspace",
    title: "Workspace & Files",
    kicker: "Confined filesystem",
    keys: [
      "filesystem.readWorkspace",
      "filesystem.writeWorkspace",
      "filesystem.deleteWorkspace",
      "memory.autoPersist",
    ],
  },
  {
    id: "execution",
    title: "Execution & Backends",
    kicker: "Local and remote runtimes",
    keys: ["shell.localExec", "backends.docker", "backends.ssh", "subagents.spawn"],
  },
  {
    id: "network",
    title: "Network & Research",
    kicker: "Outbound reach",
    keys: ["network.outboundHttp", "browser.automation", "media.generate"],
  },
  {
    id: "autonomy",
    title: "Autonomy & Self-Modification",
    kicker: "On-disk skills",
    keys: ["skills.selfModify"],
  },
  {
    id: "channels",
    title: "Channels & Schedules",
    kicker: "Delivery and automation",
    keys: ["scheduler.cronWrite", "channels.externalSend", "acp.remoteTransport"],
  },
  {
    id: "vcs",
    title: "Version Control",
    kicker: "Isolated git worktrees",
    keys: ["vcs.local", "vcs.remotePush"],
  },
];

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
      kicker: "Unmapped selectors",
      capabilities: [...remaining.values()],
    });
  }

  return grouped;
}

/** Policy requires a human decision for every remote push, so "allow" is never offered. */
export function canAlwaysAllow(key: string): boolean {
  return key !== "vcs.remotePush";
}
