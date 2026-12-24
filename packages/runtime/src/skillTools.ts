import type { PolicyEngine } from "@vanta-prime/policy";
import type {
  LoadedSkill,
  SkillResourceReadResult,
  SkillSummary,
  VantaSkillMetadata,
} from "@vanta-prime/skills";
import type { RegisteredTool } from "./types.js";

export interface SkillToolRuntime {
  registerTool(tool: RegisteredTool): void;
  activateSkill(sessionId: string, skill: ActiveSkillConstraint): void;
}

export const SKILL_TOOL_NOT_ALLOWED = "SKILL_TOOL_NOT_ALLOWED";
export const SKILL_REGULATORY_EXCLUDED = "SKILL_REGULATORY_EXCLUDED";

/**
 * Skill inspection tools stay available while a skill's `allowed-tools` list
 * is active so the model can still discover, load, and read skill resources.
 * They never add privilege: policy, verification, HITL, and Regulatory Mode
 * still apply.
 */
export const SKILL_INSPECTION_TOOLS = new Set([
  "skill_list",
  "skill_load",
  "skill_resource_read",
]);

export interface ActiveSkillConstraint {
  name: string;
  allowedTools: string[];
}

export interface SkillToolRegistry {
  listSummaries(): SkillSummary[];
  loadSkill(name: string): Promise<LoadedSkill>;
  readSkillResource(
    name: string,
    relativePath: string
  ): Promise<SkillResourceReadResult>;
}

export interface RegisterSkillToolsOptions {
  skills: SkillToolRegistry;
  allowed?: (name: string) => boolean;
  policy: PolicyEngine;
  isRegulatoryMode?: () => boolean;
}

export interface SkillAllowedToolsDecision {
  allowed: boolean;
  allowedTools: string[];
  reason?: string;
}

/**
 * Enforce `allowed-tools` for the current turn.
 *
 * Rule:
 * - Skills with an empty or omitted `allowed-tools` list do not constrain tools.
 * - When one or more active skills declare a non-empty list, a tool may run
 *   only if it is a skill-inspection tool or it appears in the intersection of
 *   every non-empty active list.
 * - This gate only narrows. It never bypasses PolicyEngine, Verifier, HITL, or
 *   Regulatory Mode.
 */
export function evaluateSkillAllowedTools(
  toolName: string,
  activeSkills: readonly ActiveSkillConstraint[]
): SkillAllowedToolsDecision {
  if (SKILL_INSPECTION_TOOLS.has(toolName)) {
    return { allowed: true, allowedTools: [] };
  }

  const constraining = activeSkills.filter((skill) => skill.allowedTools.length > 0);
  if (constraining.length === 0) {
    return { allowed: true, allowedTools: [] };
  }

  let intersection: Set<string> | undefined;
  for (const skill of constraining) {
    const next = new Set(skill.allowedTools);
    if (!intersection) {
      intersection = next;
      continue;
    }
    intersection = new Set([...intersection].filter((name) => next.has(name)));
  }

  const allowedTools = [...(intersection ?? [])];
  if (intersection?.has(toolName)) {
    return { allowed: true, allowedTools };
  }

  const skillNames = constraining.map((skill) => skill.name).join(", ");
  return {
    allowed: false,
    allowedTools,
    reason: `Tool '${toolName}' is not permitted by the active skill allowed-tools intersection (${skillNames}).`,
  };
}

export function isRegulatoryExcludedSkill(
  vanta: VantaSkillMetadata | undefined
): boolean {
  return vanta?.regulatory === "exclude";
}

function catalogEntry(summary: SkillSummary): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    name: summary.name,
    description: summary.description,
  };
  if (summary.allowedTools.length > 0) {
    entry.allowedTools = summary.allowedTools;
  }
  if (summary.vanta) {
    entry.vanta = summary.vanta;
  }
  return entry;
}

function requireSkillName(args: Record<string, unknown>): string {
  const value = args.name;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error("Argument 'name' must be a non-empty string.");
  }
  if (value.includes("\0")) {
    throw new Error("Argument 'name' must not contain null bytes.");
  }
  return value.trim();
}

export function registerSkillTools(
  runtime: SkillToolRuntime,
  options: RegisterSkillToolsOptions
): void {
  const regulatoryOn = (): boolean => options.isRegulatoryMode?.() ?? false;

  const listTool: RegisteredTool = {
    name: "skill_list",
    description:
      "List available skills (name, description, allowed-tools, and metadata.vanta summary).",
    requiredCapability: "filesystem.readWorkspace",
    parameters: { type: "object", properties: {} },
    async execute() {
      const skills = options.skills
        .listSummaries()
        .filter((s) => options.allowed?.(s.name) ?? true)
        .filter(
          (summary) => !(regulatoryOn() && isRegulatoryExcludedSkill(summary.vanta))
        )
        .map(catalogEntry);
      return JSON.stringify({ skills });
    },
  };

  const loadTool: RegisteredTool = {
    name: "skill_load",
    description:
      "Load a skill body and activate it for the current turn. Skills never add privilege.",
    requiredCapability: "filesystem.readWorkspace",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Skill name to load." },
      },
      required: ["name"],
    },
    async execute(args, ctx) {
      const name = requireSkillName(args);
      let loaded: LoadedSkill;
      try {
        if (options.allowed?.(name) === false) throw new Error("Skill denied");
        loaded = await options.skills.loadSkill(name);
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : `Skill not found: '${name}'`;
        return JSON.stringify({
          error: reason,
          code: "SKILL_NOT_FOUND",
        });
      }

      if (regulatoryOn() && isRegulatoryExcludedSkill(loaded.vanta)) {
        const reason = `Skill '${name}' is excluded in Regulatory Mode.`;
        options.policy.getAuditLog().append({
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          toolName: "skill_load",
          hookId: "runtime",
          outcome: "block",
          code: SKILL_REGULATORY_EXCLUDED,
          reason,
        });
        return JSON.stringify({
          error: reason,
          code: SKILL_REGULATORY_EXCLUDED,
        });
      }

      runtime.activateSkill(ctx.sessionId, {
        name: loaded.name,
        allowedTools: loaded.allowedTools,
      });
      options.policy.getAuditLog().append({
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        toolName: "skill_load",
        hookId: "runtime",
        outcome: "allow",
        code: "SKILL_LOADED",
        reason: `Loaded skill '${loaded.name}'`,
      });
      return JSON.stringify({
        name: loaded.name,
        description: loaded.description,
        allowedTools: loaded.allowedTools,
        vanta: loaded.vanta,
        body: loaded.body,
        activated: true,
      });
    },
  };

  const resourceTool: RegisteredTool = {
    name: "skill_resource_read",
    description:
      "Read a relative resource file from a skill directory (references/, scripts/, assets/, or another path inside that skill).",
    requiredCapability: "filesystem.readWorkspace",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Skill name." },
        path: {
          type: "string",
          description: "Path relative to the skill directory.",
        },
      },
      required: ["name", "path"],
    },
    policyArgs(args) {
      const name = typeof args.name === "string" ? args.name : "";
      const relativePath = typeof args.path === "string" ? args.path : "";
      return {
        ...args,
        // Keep model-visible `path` skill-relative; confine the real skill file.
        targetPath: `skills/${name}/${relativePath.replaceAll("\\", "/")}`,
      };
    },
    async execute(args) {
      const name = requireSkillName(args);
      const relativePath = args.path;
      if (typeof relativePath !== "string") {
        return JSON.stringify({
          ok: false,
          code: "SKILL_RESOURCE_PATH_INVALID",
          reason: "Argument 'path' must be a string.",
        });
      }
      if (options.allowed?.(name) === false) throw new Error("Skill denied");
      const result = await options.skills.readSkillResource(name, relativePath);
      return JSON.stringify(result);
    },
  };

  runtime.registerTool(listTool);
  runtime.registerTool(loadTool);
  runtime.registerTool(resourceTool);
}
