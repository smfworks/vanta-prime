import path from "node:path";

const PROTECTED_ROOTS = ["snapshots", "evidence", "verify"] as const;

/**
 * Snapshot and evidence stores are model-inaccessible. Workspace tools must
 * never read, write, or delete these paths.
 */
export function isProtectedControlPath(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!normalized || normalized === ".") return false;
  const first = normalized.split("/").filter(Boolean)[0];
  return PROTECTED_ROOTS.some((root) => first === root);
}

export function protectedControlPathReason(relPath: string): string {
  return `Access to protected control path '${relPath}' is blocked.`;
}

export function isProtectedAbsolutePath(
  workspaceRoot: string,
  absolutePath: string
): boolean {
  const rel = path.relative(path.resolve(workspaceRoot), path.resolve(absolutePath));
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  return isProtectedControlPath(rel);
}
