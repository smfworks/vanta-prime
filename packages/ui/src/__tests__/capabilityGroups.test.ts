import { describe, expect, it } from "vitest";
import {
  CAPABILITY_GROUPS,
  canAlwaysAllow,
  groupCapabilities,
  type CapabilityMetaLike,
} from "../capabilityGroups.js";

const SAMPLE: CapabilityMetaLike[] = [
  {
    key: "filesystem.readWorkspace",
    label: "Read workspace files",
    description: "Read files.",
    risk: "low",
    defaultApproval: "allow",
  },
  {
    key: "filesystem.writeWorkspace",
    label: "Write workspace files",
    description: "Write files.",
    risk: "medium",
    defaultApproval: "ask",
  },
  {
    key: "shell.localExec",
    label: "Local shell execution",
    description: "Run commands.",
    risk: "high",
    defaultApproval: "ask",
  },
  {
    key: "network.outboundHttp",
    label: "Outbound HTTP(S)",
    description: "Fetch URLs.",
    risk: "medium",
    defaultApproval: "ask",
  },
  {
    key: "skills.selfModify",
    label: "Skill self-modification",
    description: "Write skills.",
    risk: "medium",
    defaultApproval: "ask",
  },
  {
    key: "scheduler.cronWrite",
    label: "Cron job writes",
    description: "Edit jobs.",
    risk: "medium",
    defaultApproval: "ask",
  },
  {
    key: "memory.autoPersist",
    label: "Memory auto-persist",
    description: "Write notes.",
    risk: "low",
    defaultApproval: "allow",
  },
  {
    key: "browser.automation",
    label: "Browser automation",
    description: "Drive Chromium.",
    risk: "high",
    defaultApproval: "ask",
  },
];

describe("capability grouping", () => {
  it("defines the six operator-facing risk groups", () => {
    expect(CAPABILITY_GROUPS.map((group) => group.id)).toEqual([
      "workspace",
      "execution",
      "network",
      "autonomy",
      "channels",
      "vcs",
    ]);
    expect(CAPABILITY_GROUPS.map((group) => group.title)).toEqual([
      "Workspace & Files",
      "Execution & Backends",
      "Network & Research",
      "Autonomy & Self-Modification",
      "Channels & Schedules",
      "Version Control",
    ]);
  });

  it("places each known selector into its group and keeps unknown keys visible", () => {
    const grouped = groupCapabilities([
      ...SAMPLE,
      {
        key: "custom.future",
        label: "Future selector",
        description: "Unmapped.",
        risk: "medium",
        defaultApproval: "ask",
      },
    ]);

    const byId = Object.fromEntries(grouped.map((group) => [group.id, group]));
    expect(byId.workspace?.capabilities.map((cap) => cap.key)).toEqual([
      "filesystem.readWorkspace",
      "filesystem.writeWorkspace",
      "memory.autoPersist",
    ]);
    expect(byId.execution?.capabilities.map((cap) => cap.key)).toEqual([
      "shell.localExec",
    ]);
    expect(byId.network?.capabilities.map((cap) => cap.key)).toEqual([
      "network.outboundHttp",
      "browser.automation",
    ]);
    expect(byId.autonomy?.capabilities.map((cap) => cap.key)).toEqual([
      "skills.selfModify",
    ]);
    expect(byId.channels?.capabilities.map((cap) => cap.key)).toEqual([
      "scheduler.cronWrite",
    ]);
    expect(byId.other?.capabilities.map((cap) => cap.key)).toEqual(["custom.future"]);
  });

  it("omits empty groups so the console only renders populated cards", () => {
    const grouped = groupCapabilities(SAMPLE.filter((cap) => cap.key.startsWith("filesystem")));
    expect(grouped.map((group) => group.id)).toEqual(["workspace"]);
    expect(grouped[0]?.capabilities).toHaveLength(2);
  });

  it("never offers unattended remote pushes", () => {
    expect(canAlwaysAllow("vcs.remotePush")).toBe(false);
    expect(canAlwaysAllow("vcs.local")).toBe(true);
  });
});
