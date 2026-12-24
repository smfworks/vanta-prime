import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { AgentProfileStore } from "./store.js";
import { BotError } from "./botSchema.js";

export interface BotSkillBinding {
  botId: string;
  skillId: string;
  enabled: boolean;
  source: "shared" | "local";
  configuration: Record<string, unknown>;
  revision: number;
}
export interface BotWorkflowBinding {
  botId: string;
  workflowId: string;
  enabled: boolean;
  defaultInputs: Record<string, unknown>;
  revision: number;
}
export class BotBindings {
  constructor(
    private db: Database.Database,
    private store: AgentProfileStore
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS bot_bindings(owner TEXT REFERENCES agent_profiles(id) ON DELETE CASCADE, kind TEXT, id TEXT, data TEXT, PRIMARY KEY(owner,kind,id))"
    );
  }
  namespace(owner: string) {
    return this.db
      .transaction(() => {
        const current = this.list<{ id: string }>(owner, "namespace")[0];
        if (current) return current.id;
        const id = randomUUID();
        this.save(owner, "namespace", "root", { id });
        return id;
      })
      .immediate();
  }
  list<T>(owner: string, kind: string): T[] {
    return (
      this.db
        .prepare("SELECT data FROM bot_bindings WHERE owner=? AND kind=?")
        .all(owner, kind) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  claim(owner: string, kind: string, id: string, value: object) {
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO bot_bindings VALUES(?,?,?,?)")
        .run(owner, kind, id, JSON.stringify({ ...value, botId: owner })).changes === 1
    );
  }
  save(owner: string, kind: string, id: string, value?: object) {
    if (!value)
      this.db
        .prepare("DELETE FROM bot_bindings WHERE owner=? AND kind=? AND id=?")
        .run(owner, kind, id);
    else
      this.db
        .prepare("INSERT OR REPLACE INTO bot_bindings VALUES(?,?,?,?)")
        .run(owner, kind, id, JSON.stringify({ ...value, botId: owner }));
  }
  skills(botId: string) {
    const rows = this.list<BotSkillBinding>(botId, "skill");
    const names = this.store.require(botId).skills;
    const byId = new Map(rows.map((row) => [row.skillId, row]));
    return [
      ...rows.filter((r) => !r.enabled && !names.includes(r.skillId)),
      ...names.map((skillId): BotSkillBinding => {
        const existing = byId.get(skillId);
        return existing
          ? { ...existing, enabled: true }
          : {
              botId,
              skillId,
              enabled: true,
              source: "shared",
              configuration: {},
              revision: 1,
            };
      }),
    ];
  }
  bind(
    botId: string,
    kind: "skill" | "workflow",
    id: string,
    patch: {
      enabled?: boolean;
      expectedRevision?: number;
      configuration?: Record<string, unknown>;
      defaultInputs?: Record<string, unknown>;
      source?: "shared" | "local";
    },
    remove = false
  ) {
    return this.db.transaction(() => {
      const profile = this.store.require(botId);
      const old =
        kind === "skill"
          ? this.skills(botId).find((b) => b.skillId === id)
          : this.list<BotWorkflowBinding>(botId, kind).find((b) => b.workflowId === id);
      if (patch.expectedRevision !== undefined && patch.expectedRevision !== old?.revision)
        throw new BotError("BOT_REVISION_CONFLICT", "Binding changed.");
      const enabled = patch.enabled ?? old?.enabled ?? true;
      const common = { botId, enabled, revision: (old?.revision ?? 0) + 1 };
      const value =
        kind === "skill"
          ? {
              ...common,
              skillId: id,
              configuration:
                patch.configuration ?? (old && "configuration" in old ? old.configuration : {}),
              source: patch.source ?? (old && "source" in old ? old.source : "shared"),
            }
          : {
              ...common,
              workflowId: id,
              defaultInputs:
                patch.defaultInputs ?? (old && "defaultInputs" in old ? old.defaultInputs : {}),
            };
      if (kind === "skill") {
        const skills = profile.skills.filter((s) => s !== id);
        if (enabled && !remove) skills.push(id);
        this.store.update(botId, { skills });
      }
      this.save(botId, kind, id, remove ? undefined : value);
      return remove ? { removed: true } : value;
    })();
  }
}
