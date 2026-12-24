import { BotBindings } from "./botBindings.js";
import { BotRegistry, protectSystem } from "./botRegistry.js";
import { BotError } from "./botSchema.js";
import { migrateBots, saveMetadata, seedMetadata } from "./botMigrations.js";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { CAPABILITY_KEYS, type AuditLog } from "@vanta-prime/policy";
import {
  AGENT_NOT_FOUND,
  AGENT_PROFILE_CREATED,
  AGENT_PROFILE_DELETED,
  AGENT_PROFILE_DISABLED,
  AGENT_PROFILE_ENABLED,
  AGENT_PROFILE_EXISTS,
  AGENT_PROFILE_INVALID,
  AGENT_PROFILE_UPDATED,
  AGENT_ROUTE_INVALID,
  AGENT_ROUTE_SET,
  AgentError,
} from "./errors.js";
import { prepareAgentWorkspace } from "./paths.js";
import {
  normalizeAgentCapabilities,
  normalizeAgentMessaging,
  parseAgentProfileInput,
  parseAgentProfilePatch,
  parseRoutingRule,
  type AgentProfile,
  type AgentProfileInput,
  type AgentProfilePatch,
  type RoutingRule,
} from "./schema.js";

export interface AgentProfileStoreOptions {
  workspaceRoot: string;
  dbPath?: string;
  audit?: AuditLog;
}

interface ProfileRow {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  model_json: string | null;
  skills_json: string;
  capabilities_json: string;
  messaging_json: string | null;
  workspace_root: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

interface RuleRow {
  id: string;
  priority: number;
  match_json: string;
  target_agent_id: string;
  enabled: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

export class AgentProfileStore {
  readonly workspaceRoot: string;
  readonly bots: BotRegistry;
readonly bindings:BotBindings
  readonly dbPath: string;
  private readonly db: Database.Database;
  private readonly audit?: AuditLog;

  constructor(options: AgentProfileStoreOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.dbPath = options.dbPath
      ? path.resolve(options.dbPath)
      : path.join(this.workspaceRoot, "agents.db");
    this.audit = options.audit;
    fs.mkdirSync(this.workspaceRoot, { recursive: true });
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.initSchema();
    migrateBots(this.db, () => this.list());
    this.bots = new BotRegistry(this, this.db);
this.bindings = new BotBindings(this.db, this);
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        system_prompt TEXT NOT NULL,
        model_json TEXT,
        skills_json TEXT NOT NULL,
        capabilities_json TEXT NOT NULL,
        messaging_json TEXT,
        workspace_root TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_retirements(
        id TEXT PRIMARY KEY, root TEXT NOT NULL, result TEXT NOT NULL, completed_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS routing_rules (
        id TEXT PRIMARY KEY,
        priority INTEGER NOT NULL,
        match_json TEXT NOT NULL,
        target_agent_id TEXT NOT NULL,
        enabled INTEGER NOT NULL
      );
    `);
    const columns = this.db
      .prepare("PRAGMA table_info(agent_profiles)")
      .all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "messaging_json")) {
      this.db.exec("ALTER TABLE agent_profiles ADD COLUMN messaging_json TEXT");
    }
  }

  private mapProfile(row: ProfileRow): AgentProfile {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      systemPrompt: row.system_prompt,
      model: row.model_json ? (JSON.parse(row.model_json) as AgentProfile["model"]) : undefined,
      skills: JSON.parse(row.skills_json) as string[],
      capabilities: normalizeAgentCapabilities(JSON.parse(row.capabilities_json)),
      messaging: row.messaging_json
        ? normalizeAgentMessaging(JSON.parse(row.messaging_json))
        : undefined,
      workspaceRoot: row.workspace_root,
      enabled: row.enabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapRule(row: RuleRow): RoutingRule {
    return parseRoutingRule({
      id: row.id,
      priority: row.priority,
      match: JSON.parse(row.match_json),
      targetAgentId: row.target_agent_id,
      enabled: row.enabled === 1,
    });
  }

  private auditMutation(
    toolName: string,
    code: string,
    agentId: string,
    reason: string
  ): void {
    this.audit?.append({
      sessionId: "agents",
      agentId,
      toolName,
      hookId: "agents.store",
      outcome: "allow",
      code,
      reason,
    });
  }

  retiredRoots(): string[] {
    return this.db.prepare("SELECT root FROM bot_retirements").pluck().all() as string[];
  }

  private peerRoots(exceptId?: string): string[] {
    const gatewayRoot = this.workspaceRoot;
    return this.list()
      .filter((profile) => profile.id !== exceptId)
      .filter((profile) => profile.workspaceRoot !== gatewayRoot)
      .map((profile) => profile.workspaceRoot)
      .concat(this.retiredRoots());
  }

  create(input: AgentProfileInput | unknown): AgentProfile {
    return this.db.transaction(() => this.createRow(input)).immediate();
  }

  private createRow(input: AgentProfileInput | unknown): AgentProfile {
    const parsed = parseAgentProfileInput(input);
    protectSystem(parsed.id);
    if (this.get(parsed.id) || this.bots.retirement(parsed.id)) {
      throw new AgentError(
        AGENT_PROFILE_EXISTS,
        `Agent '${parsed.id}' already exists.`
      );
    }
    const workspaceRoot = prepareAgentWorkspace({
      gatewayWorkspace: this.workspaceRoot,
      agentId: parsed.id,
      requestedRoot: parsed.workspaceRoot,
      peerRoots: this.peerRoots(),
    });
    const timestamp = nowIso();
    const profile: AgentProfile = {
      id: parsed.id,
      name: parsed.name,
      description: parsed.description,
      systemPrompt: parsed.systemPrompt,
      model: parsed.model,
      skills: parsed.skills ?? [],
      capabilities: normalizeAgentCapabilities(parsed.capabilities),
      messaging: parsed.messaging,
      workspaceRoot,
      enabled: parsed.enabled ?? true,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.db
      .prepare(
        `INSERT INTO agent_profiles
          (id, name, description, system_prompt, model_json, skills_json, capabilities_json, messaging_json, workspace_root, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        profile.id,
        profile.name,
        profile.description,
        profile.systemPrompt,
        profile.model ? JSON.stringify(profile.model) : null,
        JSON.stringify(profile.skills),
        JSON.stringify(profile.capabilities),
        profile.messaging ? JSON.stringify(profile.messaging) : null,
        profile.workspaceRoot,
        profile.enabled ? 1 : 0,
        profile.createdAt,
        profile.updatedAt
      );
    this.auditMutation(
      "agents.create",
      AGENT_PROFILE_CREATED,
      profile.id,
      `Created agent profile '${profile.id}'.`
    );
    seedMetadata(this.db, profile);
    return profile;
  }

  ensureSystemProfile(id: string, gatewayWorkspace: string): AgentProfile {
    return this.db.transaction(() => this.ensureSystemProfileRow(id, gatewayWorkspace)).immediate();
  }

  private ensureSystemProfileRow(id: string, gatewayWorkspace: string): AgentProfile {
    const existing = this.get(id);
    if (existing) return existing;
    const timestamp = nowIso();
    const capabilities = normalizeAgentCapabilities(
      Object.fromEntries(
        CAPABILITY_KEYS.map((key) => [key, { enabled: true, approval: "allow" as const }])
      )
    );
    const profile: AgentProfile = {
      id,
      name: id,
      description: `System agent '${id}'.`,
      systemPrompt: "Execute the requested turn under global policy.",
      skills: [],
      capabilities,
      workspaceRoot: gatewayWorkspace,
      enabled: true,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.db
      .prepare(
        `INSERT INTO agent_profiles
          (id, name, description, system_prompt, model_json, skills_json, capabilities_json, messaging_json, workspace_root, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        profile.id,
        profile.name,
        profile.description,
        profile.systemPrompt,
        null,
        JSON.stringify(profile.skills),
        JSON.stringify(profile.capabilities),
        null,
        profile.workspaceRoot,
        1,
        profile.createdAt,
        profile.updatedAt
      );
    seedMetadata(this.db, profile);
    return profile;
  }

  get(id: string): AgentProfile | undefined {
    const row = this.db
      .prepare("SELECT * FROM agent_profiles WHERE id = ?")
      .get(id) as ProfileRow | undefined;
    return row ? this.mapProfile(row) : undefined;
  }

  require(id: string): AgentProfile {
    const profile = this.get(id);
    if (!profile) {
      throw new AgentError(AGENT_NOT_FOUND, `Agent '${id}' was not found.`);
    }
    return profile;
  }

  list(): AgentProfile[] {
    const rows = this.db
      .prepare("SELECT * FROM agent_profiles ORDER BY id ASC")
      .all() as ProfileRow[];
    return rows.map((row) => this.mapProfile(row));
  }

  update(id: string, patchInput: AgentProfilePatch | unknown): AgentProfile {
    return this.db.transaction(() => this.updateRow(id, patchInput)).immediate();
  }

  private updateRow(id: string, patchInput: AgentProfilePatch | unknown): AgentProfile {
    const current = this.require(id);
    const patch = parseAgentProfilePatch(patchInput);
    if (id === "cron" || (id === "primary" && Object.keys(patch).some(key => !["name", "description"].includes(key)))) {
      protectSystem(id);
    }
    const previous = this.bots.metadata(id);
    if (previous.status === "archived") throw new BotError("BOT_ARCHIVED", "Restore before editing.");
    const workspaceRoot = patch.workspaceRoot
      ? prepareAgentWorkspace({
          gatewayWorkspace: this.workspaceRoot,
          agentId: id,
          requestedRoot: patch.workspaceRoot,
          peerRoots: this.peerRoots(id),
        })
      : current.workspaceRoot;
    const next: AgentProfile = {
      ...current,
      name: patch.name ?? current.name,
      description: patch.description ?? current.description,
      systemPrompt: patch.systemPrompt ?? current.systemPrompt,
      model:
        patch.model === undefined
          ? current.model
          : patch.model === null
            ? undefined
            : patch.model,
      skills: patch.skills ?? current.skills,
      capabilities: patch.capabilities
        ? normalizeAgentCapabilities(patch.capabilities)
        : current.capabilities,
      messaging:
        patch.messaging === undefined
          ? current.messaging
          : patch.messaging === null
            ? undefined
            : patch.messaging,
      workspaceRoot,
      enabled: patch.enabled ?? current.enabled,
      updatedAt: nowIso(),
    };
    this.db
      .prepare(
        `UPDATE agent_profiles SET
          name = ?, description = ?, system_prompt = ?, model_json = ?, skills_json = ?,
          capabilities_json = ?, messaging_json = ?, workspace_root = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        next.name,
        next.description,
        next.systemPrompt,
        next.model ? JSON.stringify(next.model) : null,
        JSON.stringify(next.skills),
        JSON.stringify(next.capabilities),
        next.messaging ? JSON.stringify(next.messaging) : null,
        next.workspaceRoot,
        next.enabled ? 1 : 0,
        next.updatedAt,
        id
      );
    this.auditMutation(
      "agents.update",
      AGENT_PROFILE_UPDATED,
      id,
      `Updated agent profile '${id}'.`
    );
    saveMetadata(this.db, {
      ...previous,
      revision: previous.revision + 1,
      status: next.enabled ? "active" : "paused",
    });
    return next;
  }

  delete(id: string): void {
    protectSystem(id);
    this.require(id);
    this.db.prepare("DELETE FROM agent_profiles WHERE id = ?").run(id);
    this.auditMutation(
      "agents.delete",
      AGENT_PROFILE_DELETED,
      id,
      `Deleted agent profile '${id}'.`
    );
  }

  enable(id: string): AgentProfile {
    const current = this.require(id);
    if (current.enabled) return current;
    const next = this.update(id, { enabled: true });
    this.auditMutation(
      "agents.enable",
      AGENT_PROFILE_ENABLED,
      id,
      `Enabled agent profile '${id}'.`
    );
    return next;
  }

  disable(id: string): AgentProfile {
    const current = this.require(id);
    if (!current.enabled) return current;
    const next = this.update(id, { enabled: false });
    this.auditMutation(
      "agents.disable",
      AGENT_PROFILE_DISABLED,
      id,
      `Disabled agent profile '${id}'.`
    );
    return next;
  }

  listRules(): RoutingRule[] {
    const rows = this.db
      .prepare("SELECT * FROM routing_rules ORDER BY priority ASC, id ASC")
      .all() as RuleRow[];
    return rows.map((row) => this.mapRule(row));
  }

  setRules(input: unknown): RoutingRule[] {
    if (!Array.isArray(input)) {
      throw new AgentError(AGENT_ROUTE_INVALID, "Routing rules must be an array.");
    }
    const rules = input.map((item) => parseRoutingRule(item));
    const ids = new Set<string>();
    for (const rule of rules) {
      if (ids.has(rule.id)) {
        throw new AgentError(
          AGENT_ROUTE_INVALID,
          `Duplicate routing rule id '${rule.id}'.`
        );
      }
      ids.add(rule.id);
    }
    const replace = this.db.transaction(() => {
      this.db.prepare("DELETE FROM routing_rules").run();
      const insert = this.db.prepare(
        `INSERT INTO routing_rules (id, priority, match_json, target_agent_id, enabled)
         VALUES (?, ?, ?, ?, ?)`
      );
      for (const rule of rules) {
        insert.run(
          rule.id,
          rule.priority,
          JSON.stringify(rule.match),
          rule.targetAgentId,
          rule.enabled ? 1 : 0
        );
      }
    });
    replace();
    this.auditMutation(
      "agents.routes.set",
      AGENT_ROUTE_SET,
      "operator",
      `Replaced routing rules (${rules.length}).`
    );
    return this.listRules();
  }

  close(): void {
    this.db.close();
  }
}

export function assertSafeAgentId(id: string): void {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
    throw new AgentError(AGENT_PROFILE_INVALID, `Agent id '${id}' is invalid.`);
  }
}
