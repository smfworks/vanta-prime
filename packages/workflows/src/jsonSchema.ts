import type { JsonSchema, JsonSchemaObject } from "./types.js";

const KNOWN_TYPES = new Set([
  "string",
  "number",
  "integer",
  "boolean",
  "object",
  "array",
  "null",
]);

const KNOWN_KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
]);

export interface JsonSchemaIssue {
  path: string;
  message: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function joinPath(base: string, key: string): string {
  return base ? `${base}.${key}` : key;
}

export function validateJsonSchemaDocument(
  schema: unknown,
  path = ""
): JsonSchemaIssue[] {
  if (typeof schema === "boolean") return [];
  if (!isPlainObject(schema)) {
    return [{ path, message: "JSON Schema must be an object or boolean." }];
  }

  const issues: JsonSchemaIssue[] = [];
  for (const key of Object.keys(schema)) {
    if (!KNOWN_KEYWORDS.has(key)) {
      issues.push({
        path: joinPath(path, key),
        message: `Unknown JSON Schema keyword '${key}'.`,
      });
    }
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.length === 0) {
      issues.push({ path: joinPath(path, "type"), message: "type must not be empty." });
    }
    for (const type of types) {
      if (typeof type !== "string" || !KNOWN_TYPES.has(type)) {
        issues.push({
          path: joinPath(path, "type"),
          message: `Invalid JSON Schema type '${String(type)}'.`,
        });
      }
    }
  }

  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) {
      issues.push({
        path: joinPath(path, "properties"),
        message: "properties must be an object.",
      });
    } else {
      for (const [key, nested] of Object.entries(schema.properties)) {
        issues.push(
          ...validateJsonSchemaDocument(nested, joinPath(joinPath(path, "properties"), key))
        );
      }
    }
  }

  if (schema.required !== undefined) {
    if (
      !Array.isArray(schema.required) ||
      schema.required.some((item) => typeof item !== "string" || item.length === 0)
    ) {
      issues.push({
        path: joinPath(path, "required"),
        message: "required must be an array of non-empty strings.",
      });
    }
  }

  if (schema.additionalProperties !== undefined) {
    if (typeof schema.additionalProperties !== "boolean") {
      issues.push(
        ...validateJsonSchemaDocument(
          schema.additionalProperties,
          joinPath(path, "additionalProperties")
        )
      );
    }
  }

  if (schema.items !== undefined) {
    issues.push(...validateJsonSchemaDocument(schema.items, joinPath(path, "items")));
  }

  if (schema.enum !== undefined && !Array.isArray(schema.enum)) {
    issues.push({ path: joinPath(path, "enum"), message: "enum must be an array." });
  }

  for (const numeric of [
    "minLength",
    "maxLength",
    "minimum",
    "maximum",
    "minItems",
    "maxItems",
  ] as const) {
    if (schema[numeric] !== undefined) {
      const value = schema[numeric];
      if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push({
          path: joinPath(path, numeric),
          message: `${numeric} must be a finite number.`,
        });
      }
    }
  }

  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string") {
      issues.push({
        path: joinPath(path, "pattern"),
        message: "pattern must be a string.",
      });
    } else {
      try {
        new RegExp(schema.pattern);
      } catch {
        issues.push({
          path: joinPath(path, "pattern"),
          message: "pattern is not a valid regular expression.",
        });
      }
    }
  }

  return issues;
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" : "number";
  }
  return typeof value;
}

function matchesType(value: unknown, expected: string): boolean {
  const actual = typeOf(value);
  if (expected === "number") return actual === "number" || actual === "integer";
  if (expected === "integer") return actual === "integer";
  return actual === expected;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function validateAgainstJsonSchema(
  value: unknown,
  schema: JsonSchema,
  path = ""
): JsonSchemaIssue[] {
  if (schema === true) return [];
  if (schema === false) {
    return [{ path, message: "Value is rejected by a false JSON Schema." }];
  }

  const issues: JsonSchemaIssue[] = [];
  const spec = schema as JsonSchemaObject;

  if (spec.const !== undefined && !deepEqual(value, spec.const)) {
    issues.push({ path, message: "Value does not match const." });
  }

  if (spec.enum && !spec.enum.some((item) => deepEqual(item, value))) {
    issues.push({ path, message: "Value is not in enum." });
  }

  if (spec.type !== undefined) {
    const types = Array.isArray(spec.type) ? spec.type : [spec.type];
    if (!types.some((type) => matchesType(value, type))) {
      issues.push({
        path,
        message: `Expected type ${types.join("|")}, got ${typeOf(value)}.`,
      });
      return issues;
    }
  }

  if (typeof value === "string") {
    if (spec.minLength !== undefined && value.length < spec.minLength) {
      issues.push({ path, message: `String is shorter than minLength ${spec.minLength}.` });
    }
    if (spec.maxLength !== undefined && value.length > spec.maxLength) {
      issues.push({ path, message: `String is longer than maxLength ${spec.maxLength}.` });
    }
    if (spec.pattern !== undefined) {
      try {
        if (!new RegExp(spec.pattern).test(value)) {
          issues.push({ path, message: `String does not match pattern ${spec.pattern}.` });
        }
      } catch {
        issues.push({ path, message: "pattern is not a valid regular expression." });
      }
    }
  }

  if (typeof value === "number") {
    if (spec.minimum !== undefined && value < spec.minimum) {
      issues.push({ path, message: `Number is less than minimum ${spec.minimum}.` });
    }
    if (spec.maximum !== undefined && value > spec.maximum) {
      issues.push({ path, message: `Number is greater than maximum ${spec.maximum}.` });
    }
  }

  if (Array.isArray(value)) {
    if (spec.minItems !== undefined && value.length < spec.minItems) {
      issues.push({ path, message: `Array is shorter than minItems ${spec.minItems}.` });
    }
    if (spec.maxItems !== undefined && value.length > spec.maxItems) {
      issues.push({ path, message: `Array is longer than maxItems ${spec.maxItems}.` });
    }
    if (spec.items !== undefined) {
      value.forEach((item, index) => {
        issues.push(
          ...validateAgainstJsonSchema(item, spec.items!, `${path}[${index}]`)
        );
      });
    }
  }

  if (isPlainObject(value)) {
    const properties = spec.properties ?? {};
    for (const key of spec.required ?? []) {
      if (!(key in value)) {
        issues.push({
          path: joinPath(path, key),
          message: `Missing required property '${key}'.`,
        });
      }
    }
    for (const [key, nested] of Object.entries(value)) {
      if (properties[key] !== undefined) {
        issues.push(
          ...validateAgainstJsonSchema(nested, properties[key]!, joinPath(path, key))
        );
      } else if (spec.additionalProperties === false) {
        issues.push({
          path: joinPath(path, key),
          message: `Unknown property '${key}'.`,
        });
      } else if (
        spec.additionalProperties !== undefined &&
        spec.additionalProperties !== true
      ) {
        issues.push(
          ...validateAgainstJsonSchema(
            nested,
            spec.additionalProperties,
            joinPath(path, key)
          )
        );
      }
    }
  }

  return issues;
}
