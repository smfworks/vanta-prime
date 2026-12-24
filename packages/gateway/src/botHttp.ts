import type { IncomingMessage } from "node:http";
import { BotError, isAgentError } from "@vanta-prime/agents";
import { botCapabilities } from "./botApi.js";
import type { botHandlers } from "./botHandlers.js";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BotError("BOT_INVALID", "Expected a JSON object.");
  }
  return value as Record<string, unknown>;
}

export async function handleBotHttp(
  req: IncomingMessage,
  handlers: ReturnType<typeof botHandlers>,
  integrity: (method: string) => void,
  reply: (status: number, body: object) => void
): Promise<void> {
  const [path, query] = (req.url ?? "").slice("/api/bots/v1".length).split("?");
  let id: number | string | null = null;
  try {
    if (path === "/capabilities" && req.method === "GET")
      return reply(
        200,
        new URLSearchParams(query).get("execution") === "1"
          ? {
              ...botCapabilities,
              features: {
                profiles: true,
                execution: true,
                studio: Object.hasOwn(handlers, "studio.apply"),
              },
              methods: Object.keys(handlers),
            }
          : botCapabilities
      );
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 256 * 1024)
        return reply(413, {
          error: { code: "BOT_INVALID", message: "Request too large." },
        });
      chunks.push(chunk);
    }
    const body = length ? object(JSON.parse(Buffer.concat(chunks).toString("utf8"))) : {};
    let method: unknown;
    let params = body;
    const match = /^\/bots\/([a-z0-9_-]+)(?:\/(pause|resume|archive|restore))?$/.exec(path);
    if (path === "/rpc" && req.method === "POST") {
      if (typeof body.id === "number" || typeof body.id === "string") id = body.id;
      method = body.method;
      params = object(body.params === undefined ? {} : body.params);
    } else if (path === "/bots") {
      if (req.method === "GET") {
        method = "bots.list";
        params = {
          includeArchived: new URLSearchParams(query).get("includeArchived") === "true",
        };
      } else if (req.method === "POST") method = "bots.create";
    } else if (match) {
      const [, botId, action] = match;
      if (body.botId !== undefined && body.botId !== botId)
        throw new BotError("BOT_SCOPE_MISMATCH", "Conflicting bot IDs.");
      params = { ...body, botId };
      if (action && req.method === "POST") method = "bots." + action;
      if (!action && req.method === "GET") method = "bots.get";
      if (!action && req.method === "PATCH") method = "bots.update";
    }
    if (typeof method !== "string" || !Object.hasOwn(handlers, method)) {
      return reply(404, {
        id,
        error: { code: "BOT_METHOD_NOT_FOUND", message: "Unknown bot method." },
      });
    }
    try {
      integrity(method);
    } catch {
      throw new BotError("BOT_POLICY_DENIED", "Gateway integrity check failed.");
    }
    const result = await (handlers as Record<string, (p: Record<string, unknown>) => unknown>)[
      method
    ](params);
    reply(200, path === "/rpc" ? { id, result } : object(result));
  } catch (err) {
    const error =
      err instanceof BotError
        ? err
        : isAgentError(err)
          ? new BotError(err.code, err.message)
          : err instanceof Error && "code" in err && err.code === "SQLITE_CONSTRAINT_UNIQUE"
            ? new BotError("BOT_SLUG_CONFLICT", "Slug already in use.")
            : new BotError("BOT_INVALID", "Invalid bot request.");
    const status =
      error.code === "BOT_NOT_FOUND"
        ? 404
        : error.code === "BOT_POLICY_DENIED"
          ? 403
          : error.code.endsWith("_CONFLICT") || error.code === "AGENT_PROFILE_EXISTS"
            ? 409
            : 400;
    reply(status, {
      id,
      error: {
        code: error.code,
        message: error.message,
        currentRevision: error.currentRevision,
      },
    });
  }
}
