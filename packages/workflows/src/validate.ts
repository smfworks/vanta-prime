import {
  CAPABILITY_KEYS,
  effectiveMode,
  type CapabilityKey,
  type PolicyEngine,
} from "@vanta-prime/policy";
import { sha256Canonical } from "./canonical.js";
import { resolveWorkflowBudget } from "./budget.js";
import {
  validateAgainstJsonSchema,
  validateJsonSchemaDocument,
} from "./jsonSchema.js";
import { parseWorkflowSpec, parseWorkflowYaml } from "./schema.js";
import { collectTemplateRefs, type TemplateRef } from "./template.js";
import type {
  JsonSchema,
  WorkflowInputSpec,
  WorkflowSpec,
  WorkflowStepKind,
  WorkflowValidationIssue,
  WorkflowValidationResult,
} from "./types.js";

const KIND_CAPABILITIES: Record<WorkflowStepKind, CapabilityKey[]> = {
  echo: [],
  hash: [],
  "fs.read": ["filesystem.readWorkspace"],
  "fs.write": ["filesystem.writeWorkspace"],
};

function issue(
  code: WorkflowValidationIssue["code"],
  message: string,
  path?: string
): WorkflowValidationIssue {
  return path ? { code, message, path } : { code, message };
}

function inputTypeSchema(spec: WorkflowInputSpec): JsonSchema {
  if (spec.schema !== undefined) return spec.schema;
  return { type: spec.type };
}

function collectSchemas(workflow: WorkflowSpec): Array<{ path: string; schema: JsonSchema }> {
  const found: Array<{ path: string; schema: JsonSchema }> = [];
  for (const [name, input] of Object.entries(workflow.inputs)) {
    if (input.schema !== undefined) {
      found.push({ path: `inputs.${name}.schema`, schema: input.schema });
    }
  }
  for (const step of workflow.steps) {
    if (step.outputSchema !== undefined) {
      found.push({ path: `steps.${step.id}.outputSchema`, schema: step.outputSchema });
    }
    for (const [index, check] of (step.gate?.checks ?? []).entries()) {
      if ("jsonSchema" in check) {
        found.push({
          path: `steps.${step.id}.gate.checks[${index}].jsonSchema`,
          schema: check.jsonSchema,
        });
      }
    }
  }
  if (workflow.outputs.schema !== undefined) {
    found.push({ path: "outputs.schema", schema: workflow.outputs.schema });
  }
  return found;
}

function stepIndexById(workflow: WorkflowSpec): Map<string, number> {
  const map = new Map<string, number>();
  workflow.steps.forEach((step, index) => map.set(step.id, index));
  return map;
}

function classifyRef(
  ref: TemplateRef,
  workflow: WorkflowSpec,
  currentIndex: number,
  indexes: Map<string, number>
): WorkflowValidationIssue | undefined {
  const path = ref.path;
  if (path === "inputs" || path.startsWith("inputs.")) {
    const name = path === "inputs" ? "" : path.slice("inputs.".length).split(".")[0] ?? "";
    if (path !== "inputs" && !(name in workflow.inputs)) {
      return issue("UNRESOLVED_REF", `Unknown workflow input '${name}'.`, path);
    }
    return undefined;
  }
  if (path.startsWith("steps.")) {
    const parts = path.split(".");
    const stepId = parts[1] ?? "";
    if (!stepId || parts[2] !== "outputs") {
      return issue(
        "UNRESOLVED_REF",
        `Step references must use steps.<id>.outputs.`,
        path
      );
    }
    const targetIndex = indexes.get(stepId);
    if (targetIndex === undefined) {
      return issue("UNRESOLVED_REF", `Unknown step '${stepId}'.`, path);
    }
    if (targetIndex === currentIndex) {
      return issue("CYCLIC_REF", `Step '${stepId}' cannot reference its own outputs.`, path);
    }
    if (targetIndex > currentIndex) {
      return issue(
        "CYCLIC_REF",
        `Step reference '${stepId}' is not available yet; steps run in declared order.`,
        path
      );
    }
    return undefined;
  }
  return issue("UNRESOLVED_REF", `Unsupported template reference '${path}'.`, path);
}

function detectCycles(workflow: WorkflowSpec): WorkflowValidationIssue[] {
  const indexes = stepIndexById(workflow);
  const issues: WorkflowValidationIssue[] = [];
  const seen = new Set<string>();
  for (const step of workflow.steps) {
    if (seen.has(step.id)) {
      issues.push(issue("INVALID_SPEC", `Duplicate step id '${step.id}'.`, `steps.${step.id}`));
    }
    seen.add(step.id);
  }

  workflow.steps.forEach((step, index) => {
    const refs = [
      ...collectTemplateRefs(step.inputs),
      ...collectTemplateRefs(step.gate ?? {}),
    ];
    for (const ref of refs) {
      const problem = classifyRef(ref, workflow, index, indexes);
      if (problem) issues.push(problem);
    }
  });

  const outputRefs = collectTemplateRefs(workflow.outputs.values);
  const lastIndex = workflow.steps.length;
  for (const ref of outputRefs) {
    const problem = classifyRef(ref, workflow, lastIndex, indexes);
    if (problem) issues.push(problem);
  }
  return issues;
}

function validateCapabilities(workflow: WorkflowSpec): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];
  const declared = new Set(workflow.capabilities);
  for (const capability of workflow.capabilities) {
    if (!(CAPABILITY_KEYS as readonly string[]).includes(capability)) {
      issues.push(
        issue("UNKNOWN_CAPABILITY", `Unknown capability '${capability}'.`, "capabilities")
      );
    }
  }
  if (workflow.worktree === true && !declared.has("vcs.local")) {
    issues.push(
      issue(
        "UNDECLARED_CAPABILITY",
        "Workflows with worktree: true must declare capability 'vcs.local'.",
        "capabilities"
      )
    );
  }
  for (const step of workflow.steps) {
    const required = new Set<CapabilityKey>([
      ...KIND_CAPABILITIES[step.kind],
      ...(step.requiredCapabilities ?? []),
    ]);
    for (const capability of required) {
      if (!declared.has(capability)) {
        issues.push(
          issue(
            "UNDECLARED_CAPABILITY",
            `Step '${step.id}' requires undeclared capability '${capability}'.`,
            `steps.${step.id}.requiredCapabilities`
          )
        );
      }
    }
    for (const capability of step.requiredCapabilities ?? []) {
      if (!declared.has(capability)) {
        issues.push(
          issue(
            "UNDECLARED_CAPABILITY",
            `Step '${step.id}' lists undeclared capability '${capability}'.`,
            `steps.${step.id}.requiredCapabilities`
          )
        );
      }
    }
  }
  return issues;
}

export function resolveWorkflowInputs(
  workflow: WorkflowSpec,
  provided: Record<string, unknown> = {}
): { inputs?: Record<string, unknown>; errors: WorkflowValidationIssue[] } {
  const errors: WorkflowValidationIssue[] = [];
  const resolved: Record<string, unknown> = {};

  for (const key of Object.keys(provided)) {
    if (!(key in workflow.inputs)) {
      errors.push(issue("INVALID_INPUT", `Unknown input '${key}'.`, `inputs.${key}`));
    }
  }

  for (const [name, spec] of Object.entries(workflow.inputs)) {
    const required = spec.required !== false && spec.default === undefined;
    let value = provided[name];
    if (value === undefined) {
      if (spec.default !== undefined) {
        value = spec.default;
      } else if (required || spec.required === true) {
        errors.push(
          issue("MISSING_REQUIRED_INPUT", `Missing required input '${name}'.`, `inputs.${name}`)
        );
        continue;
      } else {
        continue;
      }
    }
    const schemaIssues = validateAgainstJsonSchema(value, inputTypeSchema(spec), `inputs.${name}`);
    for (const schemaIssue of schemaIssues) {
      errors.push(issue("INVALID_INPUT", schemaIssue.message, schemaIssue.path));
    }
    resolved[name] = value;
  }

  if (errors.length > 0) return { errors };
  return { inputs: resolved, errors };
}

export function validateWorkflowValue(
  value: unknown,
  options: { inputs?: Record<string, unknown>; requireInputs?: boolean } = {}
): WorkflowValidationResult {
  const parsed = parseWorkflowSpec(value);
  if (!parsed.ok) {
    return {
      ok: false,
      errors: [
        issue(
          parsed.unknownFields ? "UNKNOWN_FIELD" : "INVALID_SPEC",
          parsed.message
        ),
      ],
    };
  }

  const workflow = parsed.workflow;
  const errors: WorkflowValidationIssue[] = [];

  for (const entry of collectSchemas(workflow)) {
    for (const schemaIssue of validateJsonSchemaDocument(entry.schema, entry.path)) {
      errors.push(issue("INVALID_JSON_SCHEMA", schemaIssue.message, schemaIssue.path));
    }
  }

  errors.push(...detectCycles(workflow));
  errors.push(...validateCapabilities(workflow));

  const budgetResult = resolveWorkflowBudget(workflow.budget, workflow.steps.length);
  errors.push(...budgetResult.errors);

  let resolvedInputs: Record<string, unknown> | undefined;
  let inputHash: string | undefined;
  if (options.requireInputs || options.inputs) {
    const inputResult = resolveWorkflowInputs(workflow, options.inputs ?? {});
    errors.push(...inputResult.errors);
    resolvedInputs = inputResult.inputs;
    if (resolvedInputs) inputHash = sha256Canonical(resolvedInputs);
  }

  if (errors.length > 0 || !budgetResult.budget) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    workflow,
    workflowHash: sha256Canonical(workflow),
    budget: budgetResult.budget,
    resolvedInputs,
    inputHash,
  };
}

export function validateWorkflowYaml(
  source: string,
  options: { inputs?: Record<string, unknown>; requireInputs?: boolean } = {}
): WorkflowValidationResult {
  const parsed = parseWorkflowYaml(source);
  if (!parsed.ok) {
    return { ok: false, errors: [issue("INVALID_YAML", parsed.message)] };
  }
  return validateWorkflowValue(parsed.value, options);
}

export function checkWorkflowCapabilities(
  workflow: WorkflowSpec,
  policy: PolicyEngine
): WorkflowValidationIssue[] {
  const settings = policy.getSettings();
  const issues: WorkflowValidationIssue[] = [];
  for (const capability of workflow.capabilities) {
    const mode = effectiveMode(settings, capability);
    if (mode === "deny") {
      issues.push(
        issue(
          "CAPABILITY_DENIED",
          `Capability '${capability}' is OFF. Enable it before starting this workflow.`,
          "capabilities"
        )
      );
    }
  }
  return issues;
}

export function inferredCapabilitiesForKind(kind: WorkflowStepKind): CapabilityKey[] {
  return [...KIND_CAPABILITIES[kind]];
}
