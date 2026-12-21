import type { PluginVerifyCheck } from "./extensionTypes.js";

export interface PluginVerifyResult {
  passed: boolean;
  reason?: string;
  name?: string;
}

function fieldValue(
  args: Record<string, unknown>,
  field: string | undefined
): unknown {
  if (!field) return args;
  return args[field];
}

function fail(name: string, reason: string): PluginVerifyResult {
  return { passed: false, name, reason };
}

export function evaluatePluginVerifyChecks(
  checks: readonly PluginVerifyCheck[],
  args: Record<string, unknown>
): PluginVerifyResult {
  for (const check of checks) {
    const value = fieldValue(args, check.field);
    switch (check.assert) {
      case "required": {
        if (value === undefined || value === null || value === "") {
          return fail(
            check.name,
            `Argument '${check.field ?? "value"}' is required.`
          );
        }
        break;
      }
      case "string": {
        if (typeof value !== "string") {
          return fail(
            check.name,
            `Argument '${check.field ?? "value"}' must be a string.`
          );
        }
        break;
      }
      case "number": {
        if (typeof value !== "number" || Number.isNaN(value)) {
          return fail(
            check.name,
            `Argument '${check.field ?? "value"}' must be a number.`
          );
        }
        break;
      }
      case "boolean": {
        if (typeof value !== "boolean") {
          return fail(
            check.name,
            `Argument '${check.field ?? "value"}' must be a boolean.`
          );
        }
        break;
      }
      case "maxLength": {
        const max = typeof check.value === "number" ? check.value : Number(check.value);
        if (!Number.isFinite(max) || max < 0) {
          return fail(check.name, `Verify check '${check.name}' has an invalid maxLength.`);
        }
        const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
        if (text.length > max) {
          return fail(
            check.name,
            `Argument '${check.field ?? "value"}' exceeds maxLength ${max}.`
          );
        }
        break;
      }
      case "enum": {
        const allowed = Array.isArray(check.value) ? check.value : [];
        if (!allowed.includes(value as never)) {
          return fail(
            check.name,
            `Argument '${check.field ?? "value"}' is not in the allowed set.`
          );
        }
        break;
      }
      case "pattern": {
        if (typeof check.value !== "string" || typeof value !== "string") {
          return fail(
            check.name,
            `Argument '${check.field ?? "value"}' failed pattern verification.`
          );
        }
        let regex: RegExp;
        try {
          regex = new RegExp(check.value);
        } catch {
          return fail(check.name, `Verify check '${check.name}' has an invalid pattern.`);
        }
        if (!regex.test(value)) {
          return fail(
            check.name,
            `Argument '${check.field ?? "value"}' does not match the required pattern.`
          );
        }
        break;
      }
      default: {
        const exhaustive: never = check.assert;
        return fail(check.name, `Unsupported verify assert '${String(exhaustive)}'.`);
      }
    }
  }
  return { passed: true };
}

export function validateArgsAgainstSchema(
  schema: Record<string, unknown>,
  args: Record<string, unknown>
): { ok: true } | { ok: false; reason: string } {
  const required = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === "string")
    : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === "") {
      return { ok: false, reason: `Argument '${key}' is required.` };
    }
  }
  const properties =
    schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : undefined;
  if (!properties) return { ok: true };
  for (const [key, raw] of Object.entries(properties)) {
    if (args[key] === undefined) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const expected = (raw as { type?: unknown }).type;
    if (typeof expected !== "string") continue;
    const actual = args[key];
    const matches =
      (expected === "string" && typeof actual === "string") ||
      (expected === "number" && typeof actual === "number") ||
      (expected === "boolean" && typeof actual === "boolean") ||
      (expected === "object" && actual !== null && typeof actual === "object") ||
      (expected === "array" && Array.isArray(actual));
    if (!matches) {
      return { ok: false, reason: `Argument '${key}' must be a ${expected}.` };
    }
  }
  return { ok: true };
}
