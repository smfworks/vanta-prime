import { mkdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import type { PolicyEngine } from "@vanta-prime/policy";
import { MemoryStore, type MemoryStoreOptions } from "./store.js";
import type { SessionOwnership } from "./sessionOwnership.js";
// One database per owner keeps FTS, vector ranking and compaction local.
export class ScopedMemory extends MemoryStore {
  declare readonly ownership: SessionOwnership;
  constructor(
    root: string,
    botId: string,
    policy: PolicyEngine,
    embedder?: MemoryStoreOptions["embedder"]
  ) {
    if (!/^[a-z0-9_-]+$/.test(botId)) throw new Error("Invalid namespace");
    const dir = join(root, botId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if ([root, dir].some((p) => lstatSync(p).isSymbolicLink()))
      throw new Error("Invalid namespace");
    super(dir, policy, { botId, embedder });
  }
}
