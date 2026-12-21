import fs from "node:fs";
import path from "node:path";
import { canonicalJson, sha256Hex } from "./canonical.js";
import type { EvidenceKind, EvidenceRecord } from "./types.js";

export interface EvidenceWriteResult {
  sha256: string;
  path?: string;
}

/**
 * Content-addressed evidence writer. Always returns the SHA-256 digest of the
 * canonical JSON record. When `workspaceRoot` is set, the record is also
 * written to `<workspaceRoot>/evidence/<sha256>.json`.
 */
export function writeEvidenceRecord(
  kind: EvidenceKind,
  payload: unknown,
  workspaceRoot?: string
): EvidenceWriteResult {
  const record: EvidenceRecord = { kind, payload };
  const body = canonicalJson(record);
  const sha256 = sha256Hex(body);
  if (!workspaceRoot) {
    return { sha256 };
  }

  const dir = path.join(workspaceRoot, "evidence");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dir, `${sha256}.json`);
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, `${body}\n`, { encoding: "utf8", mode: 0o600 });
  }
  return { sha256, path: filePath };
}
