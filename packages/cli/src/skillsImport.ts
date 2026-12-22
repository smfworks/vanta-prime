import fs from "node:fs";
import path from "node:path";
import { AuditLog, SettingsStore } from "@vanta-prime/policy";
import {
  IndexTrustStore,
  defaultIndexTrustStorePath,
  digestSkillDirectory,
  importSkillLibrary,
  verifySignedIndex,
} from "@vanta-prime/skills";
import type { CliFlags } from "./args.js";
import { isInitialized, type HomeLayout } from "./home.js";
import { fail, printJson, printLine } from "./output.js";

function requireInitialized(layout: HomeLayout, json: boolean): number | null {
  if (isInitialized(layout)) return null;
  return fail(
    `Vanta Prime is not initialized at ${layout.home}. Run 'vanta init' first.`,
    json
  );
}

export async function cmdSkillsImport(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;

  const sourceDir = rest[0]?.trim();
  if (!sourceDir) {
    return fail(
      "Usage: vanta skills import <sourceDir> [--target <dir>] [--dry-run] [--strict]",
      flags.json
    );
  }

  const targetDir = flags.target?.trim()
    ? path.resolve(flags.target)
    : path.join(layout.workspace, "skills");
  const audit = new AuditLog(layout.auditDbPath);
  try {
    const settings = new SettingsStore(layout.workspace).loadSync();
    const requireSignedIndex = settings.skills.requireSignedIndex !== false;
    let verifiedEntries;
    if (requireSignedIndex) {
      const envelopePath = flags.index?.trim();
      if (!envelopePath) {
        return fail(
          "INDEX_SIGNATURE_INVALID: skills import requires --index <envelope.json> while skills.requireSignedIndex is enabled.",
          flags.json,
          { code: "INDEX_SIGNATURE_INVALID" }
        );
      }
      const store = new IndexTrustStore({
        storePath: defaultIndexTrustStorePath(layout.workspace),
        audit,
        sessionId: "cli",
        agentId: "operator",
      });
      const envelope = JSON.parse(fs.readFileSync(path.resolve(envelopePath), "utf8"));
      const verified = verifySignedIndex(envelope, store, {
        requireSigned: true,
        audit,
        sessionId: "cli",
        agentId: "operator",
      });
      if (!verified.ok) {
        return fail(`${verified.code}: ${verified.reason}`, flags.json, {
          code: verified.code,
        });
      }
      verifiedEntries = verified.verifiedEntries;
      for (const entry of verifiedEntries) {
        const skillDir = path.join(path.resolve(sourceDir), entry.relativePath ?? entry.id);
        if (fs.existsSync(path.join(skillDir, "SKILL.md"))) {
          const digest = digestSkillDirectory(skillDir);
          if (digest.toLowerCase() !== entry.sha256.toLowerCase()) {
            return fail(
              `INDEX_DIGEST_MISMATCH: skill '${entry.id}' digest does not match the signed index.`,
              flags.json,
              { code: "INDEX_DIGEST_MISMATCH" }
            );
          }
        }
      }
    }
    const report = await importSkillLibrary(path.resolve(sourceDir), targetDir, {
      dryRun: flags.dryRun,
      overwrite: flags.overwrite,
      strict: flags.strict,
      requireSignedIndex,
      verifiedEntries,
      audit,
      sessionId: "cli",
      agentId: "operator",
      workspaceRoot: layout.workspace,
    });
    if (flags.json) {
      printJson(report);
    } else {
      printLine(
        `${report.dryRun ? "Dry-run: " : ""}imported ${report.imported.length}, skipped ${report.skipped.length}, rejected ${report.rejected.length}`
      );
      for (const item of report.imported) {
        printLine(`IMPORT  ${item.name}  ${item.sha256}`);
      }
      for (const item of report.rejected) {
        printLine(`REJECT  ${item.name ?? "unknown"}  ${item.code}  ${item.reason}`);
      }
    }
    return report.ok ? 0 : 1;
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  } finally {
    audit.close();
  }
}
