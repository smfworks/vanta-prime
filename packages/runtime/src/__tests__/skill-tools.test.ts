import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { SkillRegistry } from "@vanta-prime/skills";
import {
  AgentRuntime,
  SKILL_INSPECTION_TOOLS,
  SKILL_TOOL_NOT_ALLOWED,
  registerSkillTools,
  type LlmCompletionResponse,
  type LlmProvider,
  systemAgentContext,
} from "../index.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-skill-tools-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeSkill(
  name: string,
  options: {
    description?: string;
    allowedTools?: string;
    vanta?: Record<string, unknown>;
    body?: string;
    resources?: Record<string, string>;
  } = {}
): void {
  const skillDir = path.join(dir, "skills", name);
  fs.mkdirSync(skillDir, { recursive: true });
  const metadata = options.vanta
    ? `metadata:\n  vanta:\n${Object.entries(options.vanta)
        .map(([key, value]) => {
          if (Array.isArray(value)) {
            return `    ${key}:\n${value.map((item) => `      - ${item}`).join("\n")}`;
          }
          return `    ${key}: ${JSON.stringify(value)}`;
        })
        .join("\n")}\n`
    : "";
  const allowed = options.allowedTools
    ? `allowed-tools: ${options.allowedTools}\n`
    : "";
  fs.writeFileSync(
    path.join(skillDir, "SKILL.md"),
    `---
name: ${name}
description: ${options.description ?? `${name} skill.`}
${allowed}${metadata}---

${options.body ?? `Follow the ${name} instructions.`}
`
  );
  for (const [rel, content] of Object.entries(options.resources ?? {})) {
    const target = path.join(skillDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

function providerWith(responses: LlmCompletionResponse[]) {
  const seen: unknown[] = [];
  let i = 0;
  const provider: LlmProvider = {
    id: "mock",
    async complete(req) {
      seen.push(req);
      const res = responses[Math.min(i, responses.length - 1)];
      i++;
      return res;
    },
  };
  return { provider, seen };
}

function readSettings(
  patch?: Parameters<typeof applySettingsPatch>[1]
): VantaSecuritySettings {
  let settings = loadDefaultSettings(dir);
  const { capabilities, ...rest } = patch ?? {};
  settings = applySettingsPatch(
    settings,
    {
      ...rest,
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        ...capabilities,
      },
    },
    dir
  );
  return settings;
}

async function buildSkillRuntime(options: {
  provider: LlmProvider;
  settings: VantaSecuritySettings;
  extraTools?: Array<{
    name: string;
    capability?: "filesystem.readWorkspace" | "filesystem.writeWorkspace" | "shell.localExec";
    execute: () => Promise<string>;
  }>;
}) {
  const policy = new PolicyEngine(options.settings);
  const skills = new SkillRegistry(dir, policy);
  await skills.reloadIndex();
  const runtime = new AgentRuntime({
    workspaceRoot: dir,
    model: "mock-model",
    provider: options.provider,
    policy,
    skills,
  });
  registerSkillTools(runtime, {
    skills,
    policy,
    isRegulatoryMode: () => options.settings.regulatory.enabled,
  });
  for (const tool of options.extraTools ?? []) {
    runtime.registerTool({
      name: tool.name,
      description: `${tool.name} test tool`,
      requiredCapability: tool.capability ?? "filesystem.readWorkspace",
      parameters: { type: "object", properties: {} },
      execute: tool.execute,
    });
  }
  return { runtime, policy, skills };
}

function toolMessages(seen: unknown[]): string[] {
  return seen.flatMap((req) => {
    const messages = (req as { messages?: Array<{ role: string; content: string }> })
      .messages;
    return (messages ?? [])
      .filter((message) => message.role === "tool")
      .map((message) => message.content);
  });
}

describe("skill tools", () => {
  it("lists available skills with allowed-tools and metadata.vanta summaries", async () => {
    writeSkill("release-notes", {
      description: "Draft release notes from merged changes.",
      allowedTools: "fs_read git_log",
      vanta: {
        requestedCapabilities: ["filesystem.readWorkspace"],
        agentScope: "primary",
      },
    });
    const settings = readSettings();
    const { provider, seen } = providerWith([
      { content: "", toolCalls: [{ id: "t1", name: "skill_list", arguments: {} }] },
      { content: "Listed.", toolCalls: [] },
    ]);
    const { runtime } = await buildSkillRuntime({ provider, settings });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-list",
      userPrompt: "list skills",
      settings,
    });
    expect(result.output).toBe("Listed.");
    const listed = JSON.parse(toolMessages(seen)[0] ?? "{}") as {
      skills: Array<Record<string, unknown>>;
    };
    expect(listed.skills).toEqual([
      expect.objectContaining({
        name: "release-notes",
        description: "Draft release notes from merged changes.",
        allowedTools: ["fs_read", "git_log"],
        vanta: expect.objectContaining({
          requestedCapabilities: ["filesystem.readWorkspace"],
          agentScope: "primary",
        }),
      }),
    ]);
  });

  it("loads a skill body on demand, activates it, and records an audit event", async () => {
    writeSkill("release-notes", {
      body: "Collect merged changes and summarize them.",
    });
    const settings = readSettings();
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "skill_load", arguments: { name: "release-notes" } }],
      },
      { content: "Loaded.", toolCalls: [] },
    ]);
    const { runtime, policy } = await buildSkillRuntime({ provider, settings });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-load",
      userPrompt: "load release-notes",
      settings,
    });
    expect(result.blockedTools).toEqual([]);
    const loaded = JSON.parse(toolMessages(seen)[0] ?? "{}") as {
      name: string;
      body: string;
      activated: boolean;
    };
    expect(loaded).toMatchObject({
      name: "release-notes",
      activated: true,
    });
    expect(loaded.body).toContain("Collect merged changes");
    expect(
      policy
        .getAuditLog()
        .tail(20)
        .some(
          (event) =>
            event.toolName === "skill_load" &&
            event.code === "SKILL_LOADED" &&
            event.outcome === "allow"
        )
    ).toBe(true);
  });

  it("reads a confined skill resource after the skill exists", async () => {
    writeSkill("release-notes", {
      resources: { "references/guide.md": "Follow the release guide." },
    });
    const settings = readSettings();
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [
          {
            id: "t1",
            name: "skill_resource_read",
            arguments: { name: "release-notes", path: "references/guide.md" },
          },
        ],
      },
      { content: "Read resource.", toolCalls: [] },
    ]);
    const { runtime } = await buildSkillRuntime({ provider, settings });

    await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-resource",
      userPrompt: "read the guide",
      settings,
    });
    const payload = JSON.parse(toolMessages(seen)[0] ?? "{}") as {
      ok: boolean;
      content: string;
    };
    expect(payload.ok).toBe(true);
    expect(payload.content).toBe("Follow the release guide.");
  });

  it("fails closed on traversal, absolute paths, and symlink escape", async () => {
    writeSkill("release-notes", {
      resources: { "references/guide.md": "Follow the release guide." },
    });
    fs.writeFileSync(path.join(dir, "secret.txt"), "classified-secret-value");
    fs.symlinkSync(
      path.join(dir, "secret.txt"),
      path.join(dir, "skills", "release-notes", "references", "escape.md")
    );

    const settings = readSettings();
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [
          {
            id: "t1",
            name: "skill_resource_read",
            arguments: { name: "release-notes", path: "../secret.txt" },
          },
          {
            id: "t2",
            name: "skill_resource_read",
            arguments: {
              name: "release-notes",
              path: path.join(dir, "secret.txt"),
            },
          },
          {
            id: "t3",
            name: "skill_resource_read",
            arguments: { name: "release-notes", path: "references/escape.md" },
          },
          {
            id: "t4",
            name: "skill_resource_read",
            arguments: { name: "missing-skill", path: "references/guide.md" },
          },
        ],
      },
      { content: "Rejected.", toolCalls: [] },
    ]);
    const { runtime } = await buildSkillRuntime({ provider, settings });
    await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-escape",
      userPrompt: "try to escape",
      settings,
    });

    const payloads = toolMessages(seen).map((content) => JSON.parse(content) as {
      ok?: boolean;
      code?: string;
      error?: string;
    });
    expect(payloads[0]?.code ?? payloads[0]?.error).toMatch(
      /SKILL_RESOURCE_PATH_INVALID|PATH_TRAVERSAL_BLOCKED|traversal|\.\./i
    );
    expect(payloads[1]?.code ?? payloads[1]?.error).toMatch(
      /SKILL_RESOURCE_PATH_INVALID|absolute/i
    );
    expect(payloads[2]?.code ?? payloads[2]?.error).toMatch(
      /SKILL_RESOURCE_SYMLINK_ESCAPE|outside/i
    );
    expect(payloads[3]?.code ?? payloads[3]?.error).toMatch(/SKILL_NOT_FOUND|not found/i);
    expect(toolMessages(seen).join("\n")).not.toContain("classified-secret-value");
  });

  it("keeps progressive disclosure in the system prompt", async () => {
    writeSkill("release-notes", {
      description: "Draft release notes from merged changes.",
      body: "SECRET_SKILL_BODY_SHOULD_NOT_APPEAR",
    });
    const settings = readSettings();
    const { provider, seen } = providerWith([{ content: "Hello.", toolCalls: [] }]);
    const { runtime } = await buildSkillRuntime({ provider, settings });
    await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-prompt",
      userPrompt: "hi",
      settings,
    });
    const first = seen[0] as { messages: Array<{ role: string; content: string }> };
    const system = first.messages.find((message) => message.role === "system")?.content ?? "";
    expect(system).toContain("release-notes");
    expect(system).toContain("Draft release notes from merged changes.");
    expect(system).not.toContain("SECRET_SKILL_BODY_SHOULD_NOT_APPEAR");
  });
});

describe("allowed-tools enforcement", () => {
  it("lets an allowed tool pass through normal policy", async () => {
    writeSkill("reader", { allowedTools: "fs_read skill_load" });
    const settings = readSettings();
    const execute = vi.fn(async () => "file contents");
    const { provider } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "skill_load", arguments: { name: "reader" } }],
      },
      {
        content: "",
        toolCalls: [{ id: "t2", name: "fs_read", arguments: {} }],
      },
      { content: "Read.", toolCalls: [] },
    ]);
    const { runtime } = await buildSkillRuntime({
      provider,
      settings,
      extraTools: [{ name: "fs_read", execute }],
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-allow",
      userPrompt: "use the reader skill",
      settings,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.blockedTools).toEqual([]);
    expect(result.output).toBe("Read.");
  });

  it("blocks a disallowed tool with SKILL_TOOL_NOT_ALLOWED and an audit event", async () => {
    writeSkill("reader", { allowedTools: "fs_read" });
    const settings = readSettings({
      capabilities: { "shell.localExec": { enabled: true, approval: "allow" } },
    });
    const execute = vi.fn(async () => "ran");
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "skill_load", arguments: { name: "reader" } }],
      },
      {
        content: "",
        toolCalls: [{ id: "t2", name: "shell_exec", arguments: { command: "ls" } }],
      },
      { content: "Blocked.", toolCalls: [] },
    ]);
    const { runtime, policy } = await buildSkillRuntime({
      provider,
      settings,
      extraTools: [
        { name: "shell_exec", capability: "shell.localExec", execute },
      ],
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-deny-skill",
      userPrompt: "run a shell",
      settings,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools).toEqual([
      expect.objectContaining({
        toolName: "shell_exec",
        code: SKILL_TOOL_NOT_ALLOWED,
      }),
    ]);
    expect(toolMessages(seen).join("\n")).toContain(SKILL_TOOL_NOT_ALLOWED);
    expect(
      policy
        .getAuditLog()
        .tail(20)
        .some(
          (event) =>
            event.toolName === "shell_exec" &&
            event.code === SKILL_TOOL_NOT_ALLOWED &&
            event.outcome === "block"
        )
    ).toBe(true);
  });

  it("narrows to the intersection when multiple skills with allowed-tools are active", async () => {
    writeSkill("reader", { allowedTools: "fs_read fs_write" });
    writeSkill("writer", { allowedTools: "fs_write shell_exec" });
    const settings = readSettings({
      capabilities: {
        "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
        "shell.localExec": { enabled: true, approval: "allow" },
      },
    });
    const readExec = vi.fn(async () => "read");
    const writeExec = vi.fn(async () => "wrote");
    const { provider } = providerWith([
      {
        content: "",
        toolCalls: [
          { id: "t1", name: "skill_load", arguments: { name: "reader" } },
          { id: "t2", name: "skill_load", arguments: { name: "writer" } },
        ],
      },
      {
        content: "",
        toolCalls: [
          { id: "t3", name: "fs_write", arguments: {} },
          { id: "t4", name: "fs_read", arguments: {} },
        ],
      },
      { content: "Intersected.", toolCalls: [] },
    ]);
    const { runtime } = await buildSkillRuntime({
      provider,
      settings,
      extraTools: [
        { name: "fs_read", execute: readExec },
        {
          name: "fs_write",
          capability: "filesystem.writeWorkspace",
          execute: writeExec,
        },
      ],
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-intersect",
      userPrompt: "use both skills",
      settings,
    });
    expect(writeExec).toHaveBeenCalledTimes(1);
    expect(readExec).not.toHaveBeenCalled();
    expect(result.blockedTools).toEqual([
      expect.objectContaining({ toolName: "fs_read", code: SKILL_TOOL_NOT_ALLOWED }),
    ]);
  });

  it("never lets a skill grant a capability that policy denies", async () => {
    writeSkill("writer", { allowedTools: "fs_write" });
    const settings = readSettings();
    const execute = vi.fn(async () => "wrote");
    const { provider } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "skill_load", arguments: { name: "writer" } }],
      },
      {
        content: "",
        toolCalls: [{ id: "t2", name: "fs_write", arguments: {} }],
      },
      { content: "Denied.", toolCalls: [] },
    ]);
    const { runtime } = await buildSkillRuntime({
      provider,
      settings,
      extraTools: [
        {
          name: "fs_write",
          capability: "filesystem.writeWorkspace",
          execute,
        },
      ],
    });

    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-no-grant",
      userPrompt: "write a file",
      settings,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.blockedTools).toEqual([
      expect.objectContaining({
        toolName: "fs_write",
        code: "CAPABILITY_DISABLED",
      }),
    ]);
  });

  it("keeps skill inspection tools available while a restrictive skill is active", async () => {
    writeSkill("reader", { allowedTools: "fs_read" });
    const settings = readSettings();
    const { provider, seen } = providerWith([
      {
        content: "",
        toolCalls: [{ id: "t1", name: "skill_load", arguments: { name: "reader" } }],
      },
      { content: "", toolCalls: [{ id: "t2", name: "skill_list", arguments: {} }] },
      { content: "Still listed.", toolCalls: [] },
    ]);
    const { runtime } = await buildSkillRuntime({ provider, settings });
    const result = await runtime.runTurn({
      agentContext: systemAgentContext({ agentId: "primary", workspaceRoot: dir, settings }),
      sessionId: "s-inspect",
      userPrompt: "list skills after load",
      settings,
    });
    expect(result.blockedTools).toEqual([]);
    expect(toolMessages(seen).at(-1)).toContain("reader");
    expect(SKILL_INSPECTION_TOOLS.has("skill_list")).toBe(true);
  });
});

describe("regulatory skill exclusion", () => {
  it("hides regulatory:exclude skills from skill_list and refuses skill_load", async () => {
    writeSkill("public-notes", { description: "Visible skill." });
    writeSkill("hidden-notes", {
      description: "Excluded in regulatory mode.",
      vanta: { regulatory: "exclude" },
    });
    const settings = applySettingsPatch(
      readSettings(),
      { regulatory: { enabled: true } },
      dir
    );
    const policy = new PolicyEngine(settings);
    const skills = new SkillRegistry(dir, policy);
    await skills.reloadIndex();
    const runtime = new AgentRuntime({
      workspaceRoot: dir,
      model: "mock-model",
      provider: { id: "mock", complete: async () => ({ content: "", toolCalls: [] }) },
      policy,
      skills,
    });
    registerSkillTools(runtime, {
      skills,
      policy,
      isRegulatoryMode: () => true,
    });

    const listTool = runtime.getRegisteredTool("skill_list");
    const loadTool = runtime.getRegisteredTool("skill_load");
    expect(listTool).toBeDefined();
    expect(loadTool).toBeDefined();

    const listed = JSON.parse(
      await listTool!.execute({}, { sessionId: "reg", agentId: "primary" })
    ) as { skills: Array<{ name: string }> };
    expect(listed.skills.map((skill) => skill.name)).toEqual(["public-notes"]);

    const loaded = JSON.parse(
      await loadTool!.execute(
        { name: "hidden-notes" },
        { sessionId: "reg", agentId: "primary" }
      )
    ) as { error?: string; code?: string };
    expect(loaded.code).toBe("SKILL_REGULATORY_EXCLUDED");
    expect(loaded.error).toMatch(/regulatory/i);
  });
});
