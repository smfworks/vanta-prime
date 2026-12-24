import { parseDocument, visit, isAlias, isScalar } from "yaml";
import { SKILL_ID_REGEX } from "./schema.js";
import { z } from "zod";
import { CAPABILITY_KEYS } from "@vanta-prime/policy";
import { BotIdentitySchema, BotPersonaSchema, BotModelSettingsSchema } from "./botSchema.js";

export const avatarPixels = z
  .string()
  .length(21848)
  .refine((value) => {
    const bytes = Buffer.from(value, "base64");
    return bytes.length === 16384 && bytes.toString("base64") === value;
  });
const unsafeValue =
  /(?:^|[\s"'=:(])(?:\/|~\/|[a-z]:[\\/]|\.\.\/)|\\|:\/\/|bearer\s|(?:token|password|secret|api[_-]?key)\s*[:=]|(?:env|file):|\b(?:sk-|xai-|gh[pours]_|xox[baprs]-)[\w-]+/i;
const unsafeKey =
  /password|credential|token|secret|api[_-]?key|__proto__|constructor|prototype|hook|connection|session|transcript|memoryIndex|runHistory|approvalId|providerConfig|accessKey|authorization|privateKey/i;

// Drop the entire input if any nested part is installation-specific.
export function portableInputs(values: Record<string, unknown>) {
  function safe(value: unknown, depth = 0): boolean {
    if (depth > 8) return false;
    if (typeof value === "string") return !unsafeValue.test(value);
    if (value && typeof value === "object")
      return Object.entries(value).every(
        ([key, item]) => !unsafeKey.test(key) && safe(item, depth + 1)
      );
    return true;
  }
  return Object.fromEntries(
    Object.entries(values).filter(([key, value]) => !unsafeKey.test(key) && safe(value))
  );
}
const symbol = z.string().regex(/^[a-zA-Z0-9][\w.:-]{0,127}$/);
const relative = z
  .string()
  .max(256)
  .regex(/^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/);
const target = z
  .object({
    providerId: symbol,
    modelId: z
      .string()
      .max(256)
      .regex(/^[a-zA-Z0-9_][\w.:-]*(\/[a-zA-Z0-9_][\w.:-]*)*$/),
  })
  .strict();
export const skillConfiguration = z
  .object({ instructions: z.string().max(1024).optional() })
  .strict();
const inputValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string().max(2048),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(inputValue).max(128),
    z.record(symbol, inputValue),
  ])
);
const inputs = z.record(symbol, inputValue);
const prompt = z.string().min(1).max(32000);
const trigger = z.union([
  z.object({ kind: z.literal("interval"), everySeconds: z.number().int().positive() }).strict(),
  z
    .object({ kind: z.literal("cron"), expression: z.string().max(128), timezone: relative })
    .strict(),
  z
    .object({
      kind: z.literal("event"),
      eventType: z.enum(["workflow.completed", "artifact.created"]),
      filter: z.record(symbol, symbol).optional(),
    })
    .strict(),
]);
export const manifest = z
  .object({
    apiVersion: z.literal("vanta.bots/v1"),
    kind: z.literal("BotBundle"),
    avatarPixels: avatarPixels.optional(),
    metadata: BotIdentitySchema.extend({
      name: prompt.trim().min(1).max(80),
      description: prompt.trim().min(1).max(1024),
      avatar: z.union([
        z.object({ kind: z.literal("glyph"), glyph: z.string() }).strict(),
        z.object({ kind: z.literal("icon"), icon: symbol }).strict(),
      ]),
    }).pipe(BotIdentitySchema.extend({ name: prompt, description: prompt })),
    persona: BotPersonaSchema.extend({ systemPrompt: prompt.refine((s) => !!s.trim()) }),
    model: BotModelSettingsSchema.extend({
      primary: target.nullable(),
      fallbacks: z.array(target).max(5),
    }),
    policy: z
      .object({
        capabilities: z.record(
          z.enum(CAPABILITY_KEYS),
          z.object({ enabled: z.boolean(), approval: z.enum(["ask", "allow"]) }).strict()
        ),
      })
      .strict(),
    skills: z
      .array(
        z
          .object({
            skillId: z.string().max(128).regex(SKILL_ID_REGEX),
            source: z.enum(["shared", "local"]),
            enabled: z.boolean(),
            configuration: skillConfiguration,
          })
          .strict()
      )
      .max(64),
    workflows: z
      .array(
        z.object({ workflowId: relative, enabled: z.boolean(), defaultInputs: inputs }).strict()
      )
      .max(64),
    automations: z
      .array(
        z
          .object({
            name: prompt.max(128),
            trigger,
            action: z.union([
              z.object({ kind: z.literal("prompt"), prompt }).strict(),
              z.object({ kind: z.literal("workflow"), workflowId: relative, inputs }).strict(),
            ]),
          })
          .strict()
      )
      .max(64),
  })
  .strict();
export type BotBundle = z.infer<typeof manifest>;
export function parseBundle(text: string): BotBundle {
  if (typeof text !== "string" || Buffer.byteLength(text) > 180000) throw Error("Bundle too large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    const doc = parseDocument(text, { schema: "core", uniqueKeys: true });
    if (doc.errors.length || doc.warnings.length) throw Error("Invalid YAML");
    visit(doc, (_, node, path) => {
      if (
        path.length > 24 ||
        isAlias(node) ||
        (node &&
          typeof node === "object" &&
          (("anchor" in node && node.anchor) || ("tag" in node && node.tag))) ||
        (isScalar(node) && node.value === "<<")
      )
        throw Error("Unsupported YAML");
    });
    raw = doc.toJS({ maxAliasCount: 0 });
  }
  function inspect(v: unknown, depth = 0) {
    if (depth > 12) throw Error("Nested bundle");
    if (typeof v === "string" && unsafeValue.test(v)) throw Error("Nonportable value");
    if (v && typeof v === "object")
      for (const [key, value] of Object.entries(v)) {
        if (unsafeKey.test(key)) throw Error("Nonportable key");
        if (depth !== 0 || key !== "avatarPixels") inspect(value, depth + 1);
      }
  }
  inspect(raw);
  const bundle = manifest.parse(raw);
  BotModelSettingsSchema.parse({ fallbacks: bundle.model.fallbacks });
  for (const ids of [
    bundle.skills.map((s) => s.skillId),
    bundle.workflows.map((w) => w.workflowId),
  ])
    if (new Set(ids).size !== ids.length) throw Error("Duplicate binding");
  return bundle;
}
