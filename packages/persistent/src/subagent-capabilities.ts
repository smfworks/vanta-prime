import {
  FORBIDDEN_SUBAGENT_CAPABILITIES,
  FORBIDDEN_SUBAGENT_TOOLS,
  MUTATING_SUBAGENT_TOOLS,
  READ_ONLY_SUBAGENT_TOOLS,
  SHELL_SUBAGENT_TOOLS,
  SUBAGENT_DEPTH_CAP,
  type SubagentIsolation,
} from "./subagent-types.js";

const FORBIDDEN_CAPABILITY_SET: ReadonlySet<string> = new Set(
  FORBIDDEN_SUBAGENT_CAPABILITIES
);
const FORBIDDEN_TOOL_SET: ReadonlySet<string> = new Set(FORBIDDEN_SUBAGENT_TOOLS);
const READ_ONLY_TOOL_SET: ReadonlySet<string> = new Set(READ_ONLY_SUBAGENT_TOOLS);
const MUTATING_TOOL_SET: ReadonlySet<string> = new Set(MUTATING_SUBAGENT_TOOLS);
const SHELL_TOOL_SET: ReadonlySet<string> = new Set(SHELL_SUBAGENT_TOOLS);

export interface CapabilityIntersection {
  allowed: string[];
  stripped: string[];
}

function uniqueStrings(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || out.includes(trimmed)) continue;
    out.push(trimmed);
  }
  return out;
}

/**
 * Intersect a requested capability list with the parent's effective policy.
 * The result never widens: unknown, forbidden, or parent-disabled keys are
 * stripped. Nested spawn and control-plane capabilities are always removed.
 */
export function intersectSubagentCapabilities(
  parentEnabled: readonly string[],
  requested: unknown
): CapabilityIntersection {
  const parent = new Set(parentEnabled);
  const asked = Array.isArray(requested) ? uniqueStrings(requested) : [];
  const allowed: string[] = [];
  const stripped: string[] = [];
  for (const key of asked) {
    if (
      FORBIDDEN_CAPABILITY_SET.has(key) ||
      !parent.has(key) ||
      key.startsWith("persistent.")
    ) {
      stripped.push(key);
      continue;
    }
    allowed.push(key);
  }
  return { allowed, stripped };
}

/**
 * Intersect a requested tool allowlist with the parent's tools and the
 * granted capability subset. Forbidden control tools are always stripped.
 */
export function intersectSubagentTools(input: {
  parentTools: readonly string[];
  requested: unknown;
  allowedCapabilities: readonly string[];
  isolation: SubagentIsolation;
}): { allowed: string[]; stripped: string[] } {
  const parent = new Set(input.parentTools);
  const asked = Array.isArray(input.requested)
    ? uniqueStrings(input.requested)
    : [...READ_ONLY_SUBAGENT_TOOLS];
  const caps = new Set(input.allowedCapabilities);
  const allowed: string[] = [];
  const stripped: string[] = [];
  for (const name of asked) {
    if (FORBIDDEN_TOOL_SET.has(name) || name.startsWith("persistent_")) {
      stripped.push(name);
      continue;
    }
    if (!parent.has(name)) {
      stripped.push(name);
      continue;
    }
    if (input.isolation === "in-process-restricted" && !READ_ONLY_TOOL_SET.has(name)) {
      stripped.push(name);
      continue;
    }
    if (MUTATING_TOOL_SET.has(name) && !capabilityAllowsTool(name, caps)) {
      stripped.push(name);
      continue;
    }
    if (READ_ONLY_TOOL_SET.has(name) && !caps.has("filesystem.readWorkspace") && name !== "memory_search") {
      if (name.startsWith("skill_")) {
        allowed.push(name);
        continue;
      }
      stripped.push(name);
      continue;
    }
    allowed.push(name);
  }
  return { allowed, stripped };
}

function capabilityAllowsTool(name: string, caps: ReadonlySet<string>): boolean {
  switch (name) {
    case "fs_write":
      return caps.has("filesystem.writeWorkspace");
    case "fs_delete":
      return caps.has("filesystem.deleteWorkspace");
    case "shell_exec":
      return caps.has("shell.localExec");
    case "web_fetch":
      return caps.has("network.outboundHttp");
    default:
      return false;
  }
}

export function toolsRequireDocker(tools: readonly string[]): boolean {
  return tools.some((name) => SHELL_TOOL_SET.has(name) || MUTATING_TOOL_SET.has(name));
}

export function assertSubagentDepth(origin: string | undefined, depth: unknown): void {
  if (origin === "subagent" || (typeof origin === "string" && origin.startsWith("subagent:"))) {
    throw new Error("SUBAGENT_DEPTH: subagents cannot spawn nested subagents.");
  }
  if (typeof depth === "number" && depth >= SUBAGENT_DEPTH_CAP) {
    throw new Error("SUBAGENT_DEPTH: subagent depth is capped at 1.");
  }
}

export function isForbiddenSubagentTool(name: string): boolean {
  return FORBIDDEN_TOOL_SET.has(name) || name.startsWith("persistent_");
}
