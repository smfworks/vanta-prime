import fs from "node:fs";
import { AuditLog } from "@vanta-prime/policy";
import { ValidatedSourceRegistry } from "@vanta-prime/sources";

export interface AuditVerifyResult {
  ok: boolean;
  present: boolean;
  count: number;
  brokenAt?: number;
}

export interface SourcesVerifyResult {
  ok: boolean;
  present: boolean;
  badSourceIds: string[];
}

export function verifyAuditDb(dbPath: string): AuditVerifyResult {
  if (!fs.existsSync(dbPath)) {
    return { ok: true, present: false, count: 0 };
  }
  const audit = new AuditLog(dbPath);
  try {
    const result = audit.verifyChain();
    return {
      ok: result.ok,
      present: true,
      count: result.count,
      brokenAt: result.brokenAt,
    };
  } finally {
    audit.close();
  }
}

export function verifySourcesDb(dbPath: string): SourcesVerifyResult {
  if (!fs.existsSync(dbPath)) {
    return { ok: true, present: false, badSourceIds: [] };
  }
  const registry = new ValidatedSourceRegistry(dbPath);
  try {
    const result = registry.verifyIntegrity();
    return {
      ok: result.ok,
      present: true,
      badSourceIds: result.badSourceIds,
    };
  } finally {
    registry.close();
  }
}
