import {
  BUDGET_PROFILES,
  type BudgetProfile,
} from "@vanta-prime/persistent";
import type {
  ResolvedWorkflowBudget,
  WorkflowBudgetSpec,
  WorkflowValidationIssue,
} from "./types.js";

const FRONTIER = BUDGET_PROFILES.frontier;

export const WORKFLOW_BUDGET_CEILING = {
  maxSteps: FRONTIER.maxRounds,
  maxDurationMs: FRONTIER.maxWallClockMs,
  maxTokens: FRONTIER.maxTotalTokens ?? 1_500_000,
} as const;

function profileDefaults(profile: BudgetProfile): ResolvedWorkflowBudget {
  const base = BUDGET_PROFILES[profile];
  return {
    profile,
    maxSteps: base.maxRounds,
    maxDurationMs: base.maxWallClockMs,
    maxTokens: base.maxTotalTokens ?? WORKFLOW_BUDGET_CEILING.maxTokens,
  };
}

function boundedPositiveInt(
  value: unknown,
  field: string,
  ceiling: number,
  issues: WorkflowValidationIssue[]
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    issues.push({
      code: "BUDGET_VIOLATION",
      path: `budget.${field}`,
      message: `${field} must be a finite integer.`,
    });
    return undefined;
  }
  if (value < 1) {
    issues.push({
      code: "BUDGET_VIOLATION",
      path: `budget.${field}`,
      message: `${field} must be >= 1; unbounded budgets are rejected.`,
    });
    return undefined;
  }
  if (value > ceiling) {
    issues.push({
      code: "BUDGET_VIOLATION",
      path: `budget.${field}`,
      message: `${field} exceeds the bounded ceiling of ${ceiling}.`,
    });
    return undefined;
  }
  return value;
}

export function resolveWorkflowBudget(
  spec: WorkflowBudgetSpec,
  stepCount: number
): { budget?: ResolvedWorkflowBudget; errors: WorkflowValidationIssue[] } {
  const errors: WorkflowValidationIssue[] = [];
  if (spec.profile !== "local" && spec.profile !== "frontier") {
    errors.push({
      code: "BUDGET_VIOLATION",
      path: "budget.profile",
      message: "budget.profile must be 'local' or 'frontier'.",
    });
    return { errors };
  }

  const defaults = profileDefaults(spec.profile);
  const maxSteps =
    boundedPositiveInt(
      spec.maxSteps,
      "maxSteps",
      WORKFLOW_BUDGET_CEILING.maxSteps,
      errors
    ) ?? defaults.maxSteps;
  const maxDurationMs =
    boundedPositiveInt(
      spec.maxDurationMs,
      "maxDurationMs",
      WORKFLOW_BUDGET_CEILING.maxDurationMs,
      errors
    ) ?? defaults.maxDurationMs;
  const maxTokens =
    boundedPositiveInt(
      spec.maxTokens,
      "maxTokens",
      WORKFLOW_BUDGET_CEILING.maxTokens,
      errors
    ) ?? defaults.maxTokens;

  if (stepCount > maxSteps) {
    errors.push({
      code: "BUDGET_VIOLATION",
      path: "steps",
      message: `Workflow declares ${stepCount} steps which exceeds maxSteps ${maxSteps}.`,
    });
  }

  if (errors.length > 0) return { errors };
  return {
    budget: {
      profile: spec.profile,
      maxSteps,
      maxDurationMs,
      maxTokens,
    },
    errors,
  };
}
