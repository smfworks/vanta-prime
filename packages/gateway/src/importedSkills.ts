import fs from "node:fs";
import path from "node:path";
import {
  SKILL_PROVENANCE_FILENAME,
  type SkillProvenanceSidecar,
  type SkillSummary,
} from "@vanta-prime/skills";

export interface ImportedSkillView {
  name: string;
  layer: SkillSummary["layer"];
  dirPath: string;
  provenance: SkillProvenanceSidecar | null;
}

function readSidecar(dirPath: string): SkillProvenanceSidecar | null {
  const sidecarPath = path.join(dirPath, SKILL_PROVENANCE_FILENAME);
  if (!fs.existsSync(sidecarPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(sidecarPath, "utf8")) as SkillProvenanceSidecar;
    if (
      typeof parsed.sha256 === "string" &&
      typeof parsed.importedAt === "string" &&
      typeof parsed.sourcePath === "string"
    ) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export function listImportedSkills(skills: SkillSummary[]): ImportedSkillView[] {
  return skills
    .map((skill) => ({
      name: skill.name,
      layer: skill.layer,
      dirPath: skill.dirPath,
      provenance: readSidecar(skill.dirPath),
    }))
    .filter((skill) => skill.provenance !== null);
}
