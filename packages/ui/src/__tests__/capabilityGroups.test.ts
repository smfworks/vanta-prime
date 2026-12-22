import { describe, expect, it } from "vitest";
import {
  CAPABILITY_KEYS,
  CAPABILITY_META,
  POSTURE_PRESETS,
  getPosturePreset,
  type PosturePresetId,
} from "@vanta-prime/policy";
import {
  CAPABILITY_GROUPS,
  availableModes,
  canAlwaysAllow,
  capabilityHelp,
  capabilityMode,
  groupCapabilities,
  matchingPreset,
  modePatch,
  postureChanges,
  type CapabilityMetaLike,
  type CapabilityStateLike,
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
  it("groups controls by outcome", () => {
    expect(CAPABILITY_GROUPS.map((group) => group.title)).toEqual([
      "Files",
      "Commands",
      "Web",
      "Automation",
      "Memory",
      "Integrations",
    ]);
  });

  it("places every policy capability in a group and describes it with an example", () => {
    const all = CAPABILITY_KEYS.map((key) => ({ key, ...CAPABILITY_META[key] }));
    const grouped = groupCapabilities(all);
    expect(grouped.map((group) => group.id)).not.toContain("other");
    expect(grouped.flatMap((group) => group.capabilities)).toHaveLength(all.length);
    for (const cap of all) {
      const help = capabilityHelp(cap);
      expect(help.example, cap.key).not.toBe("");
      // One sentence: a single full stop, at the end.
      expect(help.summary, cap.key).toMatch(/^[^.]+\.$/);
    }
  });

  it("keeps unknown keys visible with the description the gateway sent", () => {
    const future: CapabilityMetaLike = {
      key: "custom.future",
      label: "Future selector",
      description: "Unmapped.",
      risk: "medium",
      defaultApproval: "ask",
    };
    const byId = Object.fromEntries(
      groupCapabilities([...SAMPLE, future]).map((group) => [group.id, group])
    );
    expect(byId.files?.capabilities.map((cap) => cap.key)).toEqual([
      "filesystem.readWorkspace",
      "filesystem.writeWorkspace",
    ]);
    expect(byId.memory?.capabilities.map((cap) => cap.key)).toEqual([
      "memory.autoPersist",
      "skills.selfModify",
    ]);
    expect(byId.other?.capabilities.map((cap) => cap.key)).toEqual(["custom.future"]);
    expect(capabilityHelp(future)).toEqual({ summary: "Unmapped.", example: "" });
  });

  it("omits empty groups so the console only renders populated cards", () => {
    const grouped = groupCapabilities(SAMPLE.filter((cap) => cap.key.startsWith("filesystem")));
    expect(grouped.map((group) => group.id)).toEqual(["files"]);
    expect(grouped[0]?.capabilities).toHaveLength(2);
  });
});

describe("Off / Ask me / Allow", () => {
  it("maps one choice to the enabled and approval settings, and back", () => {
    expect(modePatch("off")).toEqual({ enabled: false });
    expect(modePatch("ask")).toEqual({ enabled: true, approval: "ask" });
    expect(modePatch("allow")).toEqual({ enabled: true, approval: "allow" });
    const key = "filesystem.readWorkspace";
    expect(capabilityMode(key, undefined)).toBe("off");
    expect(capabilityMode(key, { enabled: false, approval: "allow" })).toBe("off");
    expect(capabilityMode(key, { enabled: true, approval: "ask" })).toBe("ask");
    expect(capabilityMode(key, { enabled: true, approval: "allow" })).toBe("allow");
    // A missing approval mode must never read as permission.
    expect(capabilityMode(key, { enabled: true })).toBe("ask");
  });

  it("never offers or reports Allow for remote pushes", () => {
    expect(canAlwaysAllow("vcs.remotePush")).toBe(false);
    expect(availableModes("vcs.remotePush")).toEqual(["off", "ask"]);
    expect(capabilityMode("vcs.remotePush", { enabled: true, approval: "allow" })).toBe("ask");
    expect(availableModes("vcs.local")).toEqual(["off", "ask", "allow"]);
  });
});

describe("posture presets", () => {
  const settingsFor = (id: PosturePresetId) => {
    const preset = getPosturePreset(id);
    return {
      capabilities: structuredClone(preset.capabilities) as Record<string, CapabilityStateLike>,
      regulatory: { enabled: preset.regulatoryEnabled },
    };
  };

  it("recognises each preset and calls anything else custom", () => {
    for (const preset of POSTURE_PRESETS) {
      expect(matchingPreset(settingsFor(preset.id), POSTURE_PRESETS)?.label).toBe(preset.label);
    }
    const relaxed = settingsFor("observer");
    relaxed.capabilities["filesystem.readWorkspace"] = { enabled: true, approval: "allow" };
    expect(matchingPreset(relaxed, POSTURE_PRESETS)).toBeUndefined();

    const unknown = settingsFor("locked-down");
    unknown.capabilities["custom.future"] = { enabled: true, approval: "ask" };
    expect(matchingPreset(unknown, POSTURE_PRESETS)).toBeUndefined();
  });

  it("lists exactly what a preset would change", () => {
    const current = settingsFor("locked-down");
    current.capabilities["shell.localExec"] = { enabled: true, approval: "allow" };
    current.capabilities["filesystem.readWorkspace"] = { enabled: true, approval: "allow" };
    expect(postureChanges(current, getPosturePreset("regulatory-analyst"))).toEqual({
      capabilities: [
        { key: "filesystem.readWorkspace", from: "allow", to: "ask" },
        { key: "shell.localExec", from: "allow", to: "off" },
      ],
      regulatory: { from: false, to: true },
    });
    expect(postureChanges(settingsFor("observer"), getPosturePreset("observer"))).toEqual({
      capabilities: [],
      regulatory: null,
    });
  });
});
