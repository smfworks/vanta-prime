import { readBotBundle } from "./botDirectory.js";
import { randomUUID } from "node:crypto";
import type { CliFlags } from "./args.js";
import { DEFAULT_PORT, readToken, type HomeLayout } from "./home.js";
import { fail, printJson, printLine } from "./output.js";

export function botParams(action: string, flags: CliFlags, rest: string[]) {
  if (action === "list") return { includeArchived: true };
  const botId = rest[0] ?? flags.id;
  if (!action || !botId) throw new Error("Specify a bot action and ID. See vanta --help.");
  if (action === "get") return { botId };
  const { name, description, prompt: systemPrompt } = flags;
  if (action === "create") {
    const defaults = flags.template
      ? {}
      : {
          name: name ?? botId,
          description: description ?? `${name ?? botId} profile.`,
          systemPrompt: systemPrompt ?? `You are the ${name ?? botId} assistant.`,
        };
    return {
      operationId: flags.operationId ?? randomUUID(),
      templateId: flags.template,
      profile: { id: botId, name, description, systemPrompt, ...defaults },
    };
  }
  const expectedRevision = Number(flags.revision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new Error("Use --revision <n> from bots get.");
  }
  return action === "update"
    ? { botId, expectedRevision, patch: { name, description, systemPrompt } }
    : { botId, expectedRevision };
}

export async function cmdBots(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[],
  scoped?: { method: string; params: Record<string, unknown> }
) {
  try {
    let method = scoped?.method ?? "bots." + action;
    let params: Record<string, unknown>;
    const botId = rest[0] ?? flags.id;
    if (scoped) params = scoped.params;
    else if (action === "preview" || action === "import") {
      if (!rest[0]) throw Error("Supply a bundle filename.");
      method = action === "preview" ? "studio.preview" : "studio.apply";
      params = { bundle: readBotBundle(rest[0]), operationId: flags.operationId ?? randomUUID() };
    } else if (action === "skills") {
      const op = rest[1] ?? "list";
      if (!["list", "attach", "update", "detach"].includes(op))
        throw Error("Invalid skill operation.");
      method = "botSkills." + op;
      params = { ...JSON.parse(flags.inputsJson ?? "{}"), botId, skillId: rest[2] };
    } else if (["export", "impact", "policy", "clone", "delete"].includes(action)) {
      method = "studio." + action;
      params = {
        botId,
        format: rest[1],
        operationId: flags.operationId ?? randomUUID(),
        confirmation: rest[1],
        expectedRevision: Number(flags.revision),
      };
    } else params = botParams(action, flags, rest);
    const base = `http://${flags.host}:${flags.port ?? DEFAULT_PORT}/api/bots/v1`;
    const headers = {
      Authorization: "Bearer " + readToken(layout.tokenPath),
      "Content-Type": "application/json",
    };
    const options = {
      headers,
      signal: AbortSignal.timeout(15000),
      redirect: "error" as const,
    };
    const discovery = await fetch(base + "/capabilities", options);
    const capabilities = discovery.ok
      ? ((await discovery.json()) as {
          apiVersion?: string;
          features?: { profiles?: boolean };
        })
      : null;
    if (capabilities?.apiVersion !== "vanta.bots/v1" || !capabilities.features?.profiles) {
      throw new Error(`Bot profiles unavailable (HTTP ${discovery.status}).`);
    }
    const response = await fetch(base + "/rpc", {
      ...options,
      method: "POST",
      body: JSON.stringify({ id: 1, method, params }),
    });
    const data = (await response.json()) as {
      result?: unknown;
      error?: { message: string; currentRevision?: number };
    };
    if (!response.ok || data.error) {
      const revision = data.error?.currentRevision;
      throw new Error(
        (data.error?.message ?? "Bot request failed.") +
          (revision ? " Current revision " + revision : "")
      );
    }
    if (action === "export" && !flags.json) printLine((data.result as { bundle: string }).bundle);
    else if (flags.json) printJson(data.result);
    else printLine(JSON.stringify(data.result, null, 2));
    return 0;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), flags.json);
  }
}
