import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { AgentProfileStore } from "./store.js";
import { saveMetadata } from "./botMigrations.js";
import { botTemplates } from "./botTemplates.js";
import {
  BotError,
  BotMetadataSchema,
  CreateBotSchema,
  MutationSchema,
  UpdateBotSchema,
  type BotMetadata,
  type BotProfile,
  type BotProfilePatch,
  type BotStatus,
} from "./botSchema.js";

export type LifecycleAction = "pause" | "resume" | "archive" | "restore";

export function protectSystem(id: string): void {
  if (id === "primary" || id === "cron") {
    throw new BotError("BOT_POLICY_DENIED", "Protected system profile.");
  }
}

export class BotRegistry {
  constructor(
    private store: AgentProfileStore,
    private db: Database.Database,
  ) {}

  metadata(id: string): BotMetadata {
    const row = this.db
      .prepare("SELECT data FROM bot_metadata WHERE bot_id=?")
      .get(id) as { data: string } | undefined;
    if (!row) throw new BotError("BOT_NOT_FOUND", "Bot not found.");
    return BotMetadataSchema.parse(JSON.parse(row.data));
  }

  get(id: string): BotProfile {
    if (id === "cron") throw new BotError("BOT_NOT_FOUND", "Bot not found.");
    return this.db.transaction(() => ({
      metadata: this.metadata(id),
      agent: this.store.require(id),
    }))();
  }

  page(offset: number, limit: number) {
    return this.db.transaction(() => {
      const rows = this.db
        .prepare(
          "SELECT bot_id FROM bot_metadata WHERE bot_id <> 'cron' ORDER BY bot_id LIMIT ? OFFSET ?"
        )
        .all(limit, offset) as { bot_id: string }[];
      const total = this.db
        .prepare("SELECT count(*) FROM bot_metadata WHERE bot_id <> 'cron'")
        .pluck()
        .get() as number;
      return { items: rows.map((row) => this.get(row.bot_id)), total };
    })();
  }

  list(includeArchived = false): BotProfile[] {
    return this.db.transaction(() =>
      this.store
        .list()
        .filter((agent) => agent.id !== "cron")
        .map((agent) => ({ agent, metadata: this.metadata(agent.id) }))
        .filter((bot) => includeArchived || bot.metadata.status !== "archived"),
    )();
  }

  private validatePatch(id: string, patch: BotProfilePatch): void {
    const slug = patch.identity?.slug;
    if (
      slug &&
      this.db
        .prepare("SELECT 1 FROM bot_metadata WHERE slug=? AND bot_id<>?")
        .get(slug, id)
    ) {
      throw new BotError("BOT_SLUG_CONFLICT", "Slug already in use.");
    }
    if (patch.identity?.avatar?.kind === "image") {
      throw new BotError(
        "BOT_POLICY_DENIED",
        "Managed avatar uploads are unavailable.",
      );
    }
  }

  private apply(metadata: BotMetadata, patch: BotProfilePatch): BotMetadata {
    return saveMetadata(this.db, {
      ...metadata,
      identity: { ...metadata.identity, ...patch.identity },
      persona: { ...metadata.persona, ...patch.persona },
      modelSettings: patch.modelSettings ?? metadata.modelSettings,
    });
  }

  create(input: unknown): BotProfile {
    const request = CreateBotSchema.parse(input);
    const { operationId, templateId, profile } = request;
    protectSystem(profile.id);
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify(request, (_, value) =>
          value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(
                Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
              )
            : value,
        ),
      )
      .digest("hex");
    return this.db
      .transaction(() => {
        const prior = this.db
          .prepare("SELECT * FROM bot_operations WHERE operation_id=?")
          .get(operationId) as
          { fingerprint: string; bot_id: string | null } | undefined;
        if (prior) {
          if (prior.fingerprint !== fingerprint || !prior.bot_id) {
            throw new BotError(
              "BOT_OPERATION_CONFLICT",
              "Operation ID has already been used.",
            );
          }
          return this.get(prior.bot_id);
        }
        const template = botTemplates.find((t) => t.id === templateId);
        if (templateId && !template)
          throw new BotError("BOT_INVALID", "Unknown template.");
        this.validatePatch(profile.id, profile);
        const agent = this.store.create({ ...template, ...profile });
        const metadata = this.apply(this.metadata(agent.id), profile);
        this.db
          .prepare("INSERT INTO bot_operations VALUES (?, ?, ?)")
          .run(operationId, fingerprint, agent.id);
        return { agent, metadata };
      })
      .immediate();
  }

  private check(id: string, revision: number): BotMetadata {
    const current = this.get(id).metadata;
    if (revision !== current.revision) {
      throw new BotError(
        "BOT_REVISION_CONFLICT",
        "Profile changed.",
        current.revision,
      );
    }
    return current;
  }

  update(input: unknown): BotProfile {
    const { botId, expectedRevision, patch } = UpdateBotSchema.parse(input);
    return this.db
      .transaction(() => {
        this.check(botId, expectedRevision);
        const { identity, persona, modelSettings, ...fields } = patch;
        if (botId === "primary" && (persona || modelSettings))
          protectSystem(botId);
        this.validatePatch(botId, patch);
        const agent = this.store.update(botId, fields);
        return { agent, metadata: this.apply(this.metadata(botId), patch) };
      })
      .immediate();
  }

  transition(action: LifecycleAction, input: unknown): BotProfile {
    const { botId, expectedRevision } = MutationSchema.parse(input);
    protectSystem(botId);
    const targets: Record<LifecycleAction, BotStatus> = {
      pause: "paused",
      resume: "active",
      restore: "paused",
      archive: "archived",
    };
    return this.db
      .transaction(() => {
        const current = this.check(botId, expectedRevision);
        const status = targets[action];
        if (
          (current.status === "archived") !== (action === "restore") ||
          current.status === status
        ) {
          throw new BotError(
            "BOT_INVALID_TRANSITION",
            "Invalid lifecycle transition.",
          );
        }
        // Restore clears the archive marker before the shared profile write.
        if (action === "restore")
          saveMetadata(this.db, { ...current, status, archivedAt: undefined });
        const agent = this.store.update(botId, {
          enabled: status === "active",
        });
        const metadata = saveMetadata(this.db, {
          ...current,
          revision: current.revision + 1,
          status,
          archivedAt: status === "archived" ? agent.updatedAt : undefined,
        });
        return { agent, metadata };
      })
      .immediate();
  }
}
