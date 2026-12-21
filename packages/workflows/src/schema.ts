import { CAPABILITY_KEYS, type CapabilityKey } from "@vanta-prime/policy";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { JsonSchema, WorkflowSpec } from "./types.js";
import { WORKFLOW_API_VERSION, WORKFLOW_INPUT_TYPES, WORKFLOW_STEP_KINDS } from "./types.js";

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STEP_ID_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/;

const JsonSchemaSchema: z.ZodType<JsonSchema> = z.lazy(() =>
  z.union([z.boolean(), z.record(z.unknown())])
) as z.ZodType<JsonSchema>;

const CapabilitySchema = z.enum(CAPABILITY_KEYS);

const InputSpecSchema = z
  .object({
    type: z.enum(WORKFLOW_INPUT_TYPES),
    required: z.boolean().optional(),
    default: z.unknown().optional(),
    description: z.string().max(1024).optional(),
    schema: JsonSchemaSchema.optional(),
  })
  .strict();

const BudgetSchema = z
  .object({
    profile: z.enum(["local", "frontier"]),
    maxSteps: z.number().optional(),
    maxDurationMs: z.number().optional(),
    maxTokens: z.number().optional(),
  })
  .strict();

const GateEqualsSchema = z
  .object({
    property: z.string().min(1),
    equals: z.unknown(),
  })
  .strict();

const GateSchemaCheckSchema = z
  .object({
    jsonSchema: JsonSchemaSchema,
  })
  .strict();

const GateSchema = z
  .object({
    checks: z.array(z.union([GateEqualsSchema, GateSchemaCheckSchema])).min(1),
  })
  .strict();

const OnFailureSchema = z
  .object({
    policy: z.enum(["fail", "retry", "skip"]),
    maxRetries: z.number().int().min(0).max(3).optional(),
  })
  .strict();

const StepSchema = z
  .object({
    id: z.string().regex(STEP_ID_RE),
    name: z.string().min(1).max(128),
    kind: z.enum(WORKFLOW_STEP_KINDS),
    inputs: z.record(z.unknown()).default({}),
    outputSchema: JsonSchemaSchema.optional(),
    gate: GateSchema.optional(),
    onFailure: OnFailureSchema.optional(),
    requiredCapabilities: z.array(CapabilitySchema).optional(),
  })
  .strict();

const OutputsSchema = z
  .object({
    schema: JsonSchemaSchema.optional(),
    values: z.record(z.unknown()),
  })
  .strict();

export const WorkflowSpecSchema = z
  .object({
    apiVersion: z.literal(WORKFLOW_API_VERSION),
    name: z.string().regex(NAME_RE).max(64),
    version: z.string().regex(VERSION_RE),
    description: z.string().max(2048).optional(),
    inputs: z.record(InputSpecSchema).default({}),
    capabilities: z.array(CapabilitySchema).default([]),
    budget: BudgetSchema,
    steps: z.array(StepSchema).min(1),
    outputs: OutputsSchema,
    worktree: z.boolean().optional(),
  })
  .strict();

export function parseWorkflowYaml(source: string):
  | { ok: true; value: unknown }
  | { ok: false; message: string } {
  try {
    const parsed: unknown = parseYaml(source);
    if (parsed === null || parsed === undefined) {
      return { ok: false, message: "Workflow YAML is empty." };
    }
    return { ok: true, value: parsed };
  } catch (err: unknown) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Invalid YAML.",
    };
  }
}

export function parseWorkflowSpec(value: unknown):
  | { ok: true; workflow: WorkflowSpec }
  | { ok: false; unknownFields: boolean; message: string } {
  const result = WorkflowSpecSchema.safeParse(value);
  if (result.success) {
    return { ok: true, workflow: result.data as WorkflowSpec };
  }
  const unknownFields = result.error.issues.some(
    (issue) => issue.code === "unrecognized_keys"
  );
  const message = result.error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
  return { ok: false, unknownFields, message };
}

export function isCapabilityKey(value: string): value is CapabilityKey {
  return (CAPABILITY_KEYS as readonly string[]).includes(value);
}
