const TEMPLATE_RE = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;
const FULL_TEMPLATE_RE = /^\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}$/;

export interface TemplateRef {
  raw: string;
  path: string;
}

export function collectTemplateRefs(value: unknown, into: TemplateRef[] = []): TemplateRef[] {
  if (typeof value === "string") {
    for (const match of value.matchAll(TEMPLATE_RE)) {
      into.push({ raw: match[0], path: match[1]! });
    }
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTemplateRefs(item, into);
    return into;
  }
  if (value && typeof value === "object") {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      collectTemplateRefs(nested, into);
    }
  }
  return into;
}

export function lookupPath(root: unknown, dotted: string): unknown {
  const parts = dotted.split(".").filter((part) => part.length > 0);
  let current: unknown = root;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
      continue;
    }
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export interface InterpolationContext {
  inputs: Record<string, unknown>;
  steps: Record<string, { outputs: unknown }>;
}

function resolveRef(path: string, ctx: InterpolationContext): unknown {
  if (path === "inputs" || path.startsWith("inputs.")) {
    const rest = path === "inputs" ? "" : path.slice("inputs.".length);
    return rest ? lookupPath(ctx.inputs, rest) : ctx.inputs;
  }
  if (path.startsWith("steps.")) {
    return lookupPath({ steps: ctx.steps }, path);
  }
  return undefined;
}

function stringifyTemplateValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function interpolateValue(value: unknown, ctx: InterpolationContext): unknown {
  if (typeof value === "string") {
    const full = value.match(FULL_TEMPLATE_RE);
    if (full) {
      const resolved = resolveRef(full[1]!, ctx);
      if (resolved === undefined) {
        throw new Error(`Unresolved template reference '${full[1]}'.`);
      }
      return resolved;
    }
    return value.replace(TEMPLATE_RE, (_raw, path: string) => {
      const resolved = resolveRef(path, ctx);
      if (resolved === undefined) {
        throw new Error(`Unresolved template reference '${path}'.`);
      }
      return stringifyTemplateValue(resolved);
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => interpolateValue(item, ctx));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out[key] = interpolateValue(nested, ctx);
    }
    return out;
  }
  return value;
}

export function interpolateRecord(
  value: Record<string, unknown>,
  ctx: InterpolationContext
): Record<string, unknown> {
  return interpolateValue(value, ctx) as Record<string, unknown>;
}
