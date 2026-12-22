import fs from "node:fs";
import path from "node:path";

export const SKILL_PROVENANCE_LEDGER_FILENAME = "skills-provenance.json";

export interface SkillProvenanceLedgerEntry {
  name: string;
  relativeDir: string;
  sha256: string;
  importedAt: string;
}

export interface SkillProvenanceLedger {
  version: 1;
  skills: Record<string, SkillProvenanceLedgerEntry>;
}

export function defaultProvenanceLedgerPath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), "verify", SKILL_PROVENANCE_LEDGER_FILENAME);
}

export function readProvenanceLedger(ledgerPath: string): SkillProvenanceLedger {
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as SkillProvenanceLedger;
    if (!parsed || parsed.version !== 1 || typeof parsed.skills !== "object" || !parsed.skills) {
      return { version: 1, skills: {} };
    }
    return parsed;
  } catch {
    return { version: 1, skills: {} };
  }
}

export function writeProvenanceLedger(
  ledgerPath: string,
  ledger: SkillProvenanceLedger
): void {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true, mode: 0o700 });
  const tempPath = `${ledgerPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tempPath, 0o600);
  fs.renameSync(tempPath, ledgerPath);
  fs.chmodSync(ledgerPath, 0o600);
}

export function recordImportedSkillDigest(input: {
  ledgerPath: string;
  name: string;
  skillDir: string;
  workspaceRoot: string;
  sha256: string;
  importedAt: string;
}): void {
  const ledger = readProvenanceLedger(input.ledgerPath);
  const relativeDir = path
    .relative(path.resolve(input.workspaceRoot), path.resolve(input.skillDir))
    .replaceAll("\\", "/");
  ledger.skills[input.name] = {
    name: input.name,
    relativeDir,
    sha256: input.sha256.toLowerCase(),
    importedAt: input.importedAt,
  };
  writeProvenanceLedger(input.ledgerPath, ledger);
}
