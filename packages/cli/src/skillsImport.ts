import path from "node:path";
import { AuditLog } from "@vanta-prime/policy";
import { importSkillLibrary } from "@vanta-prime/skills";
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
    const report = await importSkillLibrary(path.resolve(sourceDir), targetDir, {
      dryRun: flags.dryRun,
      overwrite: flags.overwrite,
      strict: flags.strict,
      audit,
      sessionId: "cli",
      agentId: "operator",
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
