import fs from "node:fs";
import path from "node:path";
import { confineToWorkspace } from "@vanta-prime/policy";
import { validateWorkflowYaml } from "./validate.js";
import type { DiscoveredWorkflow } from "./types.js";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "snapshots",
  "evidence",
  "dist",
  "workflows",
]);

const MAX_WORKFLOW_BYTES = 256 * 1024;

function walk(root: string, current: string, found: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(current, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      walk(root, full, found);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".vanta.yaml")) {
      found.push(full);
    }
  }
}

export function discoverWorkflowFiles(workspaceRoot: string): string[] {
  const root = path.resolve(workspaceRoot);
  const found: string[] = [];
  walk(root, root, found);
  return found.sort((a, b) => a.localeCompare(b));
}

export function readWorkflowFile(
  workspaceRoot: string,
  filePath: string
): { ok: true; absolutePath: string; relativePath: string; source: string } | { ok: false; message: string } {
  const confined = confineToWorkspace(workspaceRoot, filePath, []);
  if (!confined.ok) {
    return { ok: false, message: confined.reason };
  }
  if (!confined.resolved.endsWith(".vanta.yaml")) {
    return { ok: false, message: "Workflow files must end with .vanta.yaml." };
  }
  let stats: fs.Stats;
  try {
    stats = fs.statSync(confined.resolved);
  } catch {
    return { ok: false, message: `Workflow file not found: ${filePath}` };
  }
  if (!stats.isFile()) {
    return { ok: false, message: `Workflow path is not a file: ${filePath}` };
  }
  if (stats.size > MAX_WORKFLOW_BYTES) {
    return { ok: false, message: "Workflow file exceeds the 256 KiB size cap." };
  }
  const source = fs.readFileSync(confined.resolved, "utf8");
  const relativePath = path
    .relative(path.resolve(workspaceRoot), confined.resolved)
    .replaceAll(path.sep, "/");
  return {
    ok: true,
    absolutePath: confined.resolved,
    relativePath,
    source,
  };
}

export function discoverWorkflows(workspaceRoot: string): DiscoveredWorkflow[] {
  return discoverWorkflowFiles(workspaceRoot).map((absolutePath) => {
    const relativePath = path
      .relative(path.resolve(workspaceRoot), absolutePath)
      .replaceAll(path.sep, "/");
    try {
      const source = fs.readFileSync(absolutePath, "utf8");
      const validated = validateWorkflowYaml(source);
      if (!validated.ok) {
        return {
          path: relativePath,
          valid: false,
          errors: validated.errors,
        };
      }
      return {
        path: relativePath,
        name: validated.workflow.name,
        version: validated.workflow.version,
        description: validated.workflow.description,
        valid: true,
      };
    } catch (err: unknown) {
      return {
        path: relativePath,
        valid: false,
        errors: [
          {
            code: "INVALID_YAML",
            message: err instanceof Error ? err.message : "Unable to read workflow file.",
          },
        ],
      };
    }
  });
}
