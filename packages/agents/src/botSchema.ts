import { z } from "zod";
import { AgentIdSchema, type AgentProfile } from "./schema.js";

export class BotError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly currentRevision?: number,
  ) {
    super(message);
  }
}

export const BotStatusSchema = z.enum(["active", "paused", "archived"]);
export const RevisionSchema = z.number().int().positive().safe();
const segments = new Intl.Segmenter("en", { granularity: "grapheme" });
const label = z.string().trim().min(1).max(128);
export const BotIdentitySchema = z
  .object({
    slug: AgentIdSchema,
    tagline: z.string().max(140),
    role: z.string().max(80),
    avatar: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("glyph"),
          glyph: label.refine((v) => [...segments.segment(v)].length === 1),
        })
        .strict(),
      z.object({ kind: z.literal("icon"), icon: label }).strict(),
      z.object({ kind: z.literal("image"), assetId: AgentIdSchema }).strict(),
    ]),
    accentColor: z.string().regex(/^#[a-fA-F0-9]{6}$/),
    tags: z
      .array(label.max(40))
      .max(12)
      .transform((tags) => [...new Set(tags)]),
  })
  .strict();
export const BotPersonaSchema = z
  .object({
    responseStyle: z.string().max(512).optional(),
    guardrails: z.array(label.max(1024)).max(32),
    starterPrompts: z.array(label.max(512)).max(12),
  })
  .strict();
export const BotModelSettingsSchema = z
  .object({
    fallbacks: z
      .array(z.object({ providerId: label, modelId: label.max(256) }).strict())
      .max(5)
      .refine(
        (items) =>
          new Set(items.map((item) => JSON.stringify(item))).size ===
          items.length,
      ),
    temperature: z.number().min(0).max(2).optional(),
    reasoning: z.enum(["off", "low", "medium", "high"]).optional(),
    contextLimit: RevisionSchema.optional(),
  })
  .strict();
export const BotMetadataSchema = z
  .object({
    botId: AgentIdSchema,
    identity: BotIdentitySchema,
    persona: BotPersonaSchema,
    modelSettings: BotModelSettingsSchema,
    status: BotStatusSchema,
    revision: RevisionSchema,
    archivedAt: z.string().datetime().optional(),
  })
  .strict()
  .refine((m) => (m.status === "archived") === Boolean(m.archivedAt));
export type BotMetadata = z.infer<typeof BotMetadataSchema>;
export type BotIdentity = BotMetadata["identity"];
export type BotAvatar = BotIdentity["avatar"];
export type BotPersona = BotMetadata["persona"];
export type BotStatus = BotMetadata["status"];
export type BotModelSettings = BotMetadata["modelSettings"];
export type BotModelTarget = BotModelSettings["fallbacks"][number];
export interface BotProfile {
  agent: AgentProfile;
  metadata: BotMetadata;
}

const fields = z
  .object({
    name: label.max(80),
    description: label.max(1024),
    systemPrompt: z.string().min(1).max(32000),
    model: z.record(z.unknown()).nullable(),
    skills: z.array(z.string()),
    capabilities: z.record(z.unknown()),
    messaging: z.record(z.unknown()).nullable(),
    identity: BotIdentitySchema.partial(),
    persona: BotPersonaSchema.partial(),
    modelSettings: BotModelSettingsSchema,
  })
  .partial()
  .strict();
export const CreateBotSchema = z
  .object({
    operationId: label,
    paused: z.boolean().optional(),
    templateId: AgentIdSchema.optional(),
    profile: fields.extend({ id: AgentIdSchema }),
  })
  .strict();
export const MutationSchema = z
  .object({ botId: AgentIdSchema, expectedRevision: RevisionSchema })
  .strict();
export const UpdateBotSchema = MutationSchema.extend({
  patch: fields.refine((p) => Object.keys(p).length > 0),
});
export type BotCreateInput = z.input<typeof CreateBotSchema>["profile"];
export type BotProfilePatch = z.input<typeof UpdateBotSchema>["patch"];
