export type SkillLayer = "bundled" | "user" | "workspace" | "agent";

export interface SkillShadowedShape {
  layer: SkillLayer;
  path: string;
  description: string;
}

export interface SkillSummaryShape {
  name: string;
  description: string;
  allowedTools: string[];
  metadata?: Record<string, unknown>;
  layer: SkillLayer;
  shadowed: SkillShadowedShape[];
}

export interface InvalidSkillShape {
  name: string;
  layer: SkillLayer;
  path: string;
  errors: string[];
}

export interface SkillRootShape {
  layer: SkillLayer;
  path: string;
  present: boolean;
}

export interface SkillDiscoveryShape {
  skills: SkillSummaryShape[];
  invalidSkills: InvalidSkillShape[];
  roots: SkillRootShape[];
}

export interface SkillViewShape {
  name: string;
  description: string;
  layer: SkillLayer;
  path: string;
  raw: string;
  body: string;
  allowedTools: string[];
  metadata?: Record<string, unknown>;
  shadowed: SkillShadowedShape[];
  resources: string[];
  invalid: boolean;
  errors: string[];
}

export interface SkillValidateShape {
  ok: boolean;
  name: string;
  errors: string[];
}

export interface SkillSaveShape {
  saved: boolean;
  path?: string;
  snapshotId?: string;
  blockedReason?: string;
  code?: string;
  errors?: string[];
  verification?: {
    status: string;
    proposalId?: string;
    evidenceSha256?: string;
  };
}

export const SKILL_LAYER_LABELS: Record<SkillLayer, string> = {
  bundled: "bundled",
  user: "user",
  workspace: "workspace",
  agent: "agent",
};

export function isSkillLayer(value: unknown): value is SkillLayer {
  return (
    value === "bundled" ||
    value === "user" ||
    value === "workspace" ||
    value === "agent"
  );
}

export function allowedToolsSummary(tools: readonly string[]): string {
  if (tools.length === 0) return "No tool allowlist";
  if (tools.length <= 3) return tools.join(", ");
  return `${tools.slice(0, 3).join(", ")} +${tools.length - 3}`;
}

export function shadowingLabel(shadowed: readonly SkillShadowedShape[]): string {
  if (shadowed.length === 0) return "";
  const layers = [...new Set(shadowed.map((entry) => entry.layer))];
  return `Shadows ${layers.join(", ")}`;
}

export function defaultNewSkillMarkdown(name = "new-skill"): string {
  return `---
name: ${name}
description: Describe what this skill does and when to use it.
---

Write the skill instructions here.
`;
}

export function extractSkillName(content: string): string {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return "";
  const nameLine = match[1]
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("name:"));
  if (!nameLine) return "";
  return nameLine.slice("name:".length).trim().replace(/^["']|["']$/g, "");
}

export function validationBadge(
  result: SkillValidateShape | null,
  pending: boolean
): { label: string; tone: "muted" | "verified" | "block" | "warn" } {
  if (pending) return { label: "Validating…", tone: "warn" };
  if (!result) return { label: "Not validated", tone: "muted" };
  if (result.ok) return { label: "Valid", tone: verifiedTone() };
  return { label: "Invalid", tone: "block" };
}

function verifiedTone(): "verified" {
  return "verified";
}

export function saveStatusMessage(result: SkillSaveShape): string {
  if (result.saved) {
    const snapshot = result.snapshotId
      ? ` Snapshot ${result.snapshotId.slice(0, 8)} is available in Snapshots.`
      : " The change is recorded in Snapshots.";
    return `Saved ${result.path ?? "skill"}.${snapshot}`;
  }
  const code = result.code ? `${result.code}: ` : "";
  return `${code}${result.blockedReason ?? "Skill was not saved."}`;
}

export function canEditSkill(layer: SkillLayer | undefined): boolean {
  return layer === "workspace" || layer === undefined;
}
