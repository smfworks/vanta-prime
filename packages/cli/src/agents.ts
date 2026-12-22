import type { CliFlags } from "./args.js";
import { DEFAULT_PORT, isInitialized, readToken, type HomeLayout } from "./home.js";
import { fail, printJson, printLine } from "./output.js";

function requireInitialized(layout: HomeLayout, json: boolean): number | null {
  if (isInitialized(layout)) return null;
  return fail(
    `Vanta Prime is not initialized at ${layout.home}. Run 'vanta init' first.`,
    json
  );
}

async function gatewayRpc(
  layout: HomeLayout,
  flags: CliFlags,
  method: string,
  params: Record<string, unknown> = {}
): Promise<unknown> {
  const token = readToken(layout.tokenPath);
  const port = flags.port ?? DEFAULT_PORT;
  const ws = new WebSocket(
    `ws://${flags.host}:${port}/?token=${encodeURIComponent(token)}`
  );
  try {
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () =>
        reject(new Error("Failed to connect to the local gateway."))
      );
    });
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Gateway ${method} timed out.`));
      }, 15_000);
      ws.addEventListener("message", (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            id?: number;
            result?: unknown;
            error?: { message?: string };
          };
          if (msg.id !== 1) return;
          clearTimeout(timer);
          if (msg.error) {
            reject(new Error(msg.error.message ?? `Gateway ${method} failed.`));
            return;
          }
          resolve(msg.result);
        } catch (err: unknown) {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
    });
  } finally {
    ws.close();
  }
}

function printResult(flags: CliFlags, result: unknown): number {
  if (flags.json) {
    printJson(result);
    return 0;
  }
  printLine(JSON.stringify(result, null, 2));
  return 0;
}

export async function cmdAgents(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  try {
    switch (action) {
      case "list":
        return printResult(flags, await gatewayRpc(layout, flags, "agents.list"));
      case "show": {
        const id = rest[0]?.trim() || flags.id?.trim();
        if (!id) {
          return fail("Usage: vanta agents show <id>", flags.json);
        }
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "agents.get", { id })
        );
      }
      case "create": {
        const id = rest[0]?.trim() || flags.id?.trim();
        if (!id) {
          return fail("Usage: vanta agents create <id> [--name <name>]", flags.json);
        }
        const name = flags.name?.trim() || id;
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "agents.create", {
            id,
            name,
            description: flags.description?.trim() || `${name} agent profile.`,
            systemPrompt:
              flags.prompt?.trim() || `You are the ${name} agent.`,
          })
        );
      }
      case "delete": {
        const id = rest[0]?.trim() || flags.id?.trim();
        if (!id) {
          return fail("Usage: vanta agents delete <id>", flags.json);
        }
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "agents.delete", { id })
        );
      }
      case "routes":
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "agents.routes.list")
        );
      case "resolve": {
        const envelope: Record<string, unknown> = {};
        if (flags.origin) envelope.origin = flags.origin;
        if (flags.channel) envelope.channelId = flags.channel;
        if (flags.topic) envelope.topic = flags.topic;
        if (flags.intent) envelope.intent = flags.intent;
        if (rest[0]?.trim() && !envelope.topic) envelope.topic = rest[0].trim();
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "agents.routes.resolve", envelope)
        );
      }
      case "send": {
        const fromAgentId = rest[0]?.trim() || flags.from?.trim();
        const toAgentId = rest[1]?.trim() || flags.to?.trim();
        const text = rest.slice(2).join(" ").trim() || flags.payload?.trim();
        if (!fromAgentId || !toAgentId || !text) {
          return fail(
            "Usage: vanta agents send <fromAgentId> <toAgentId> <text>",
            flags.json
          );
        }
        let payload: unknown = text;
        if (text.startsWith("{") || text.startsWith("[")) {
          try {
            payload = JSON.parse(text) as unknown;
          } catch {
            payload = text;
          }
        }
        const params: Record<string, unknown> = {
          agentId: fromAgentId,
          toAgentId,
          payload,
        };
        if (flags.origin) params.origin = flags.origin;
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "agents.send", params)
        );
      }
      case "messages": {
        const sub = rest[0]?.trim() || "list";
        if (sub === "list") {
          const params: Record<string, unknown> = {};
          const agentId = rest[1]?.trim() || flags.id?.trim();
          if (agentId) params.agentId = agentId;
          if (flags.status) params.status = flags.status;
          return printResult(
            flags,
            await gatewayRpc(layout, flags, "agents.messages.list", params)
          );
        }
        if (sub === "get") {
          const messageId = rest[1]?.trim() || flags.id?.trim();
          if (!messageId) {
            return fail("Usage: vanta agents messages get <id>", flags.json);
          }
          return printResult(
            flags,
            await gatewayRpc(layout, flags, "agents.messages.get", { id: messageId })
          );
        }
        if (sub === "ack") {
          const messageId = rest[1]?.trim() || flags.id?.trim();
          if (!messageId) {
            return fail("Usage: vanta agents messages ack <id> [--id <agentId>]", flags.json);
          }
          const ackAgentId = flags.from?.trim() || flags.id?.trim() || "";
          if (!ackAgentId) {
            return fail("Usage: vanta agents messages ack <id> --from <agentId>", flags.json);
          }
          const params: Record<string, unknown> = { id: messageId, agentId: ackAgentId };
          return printResult(
            flags,
            await gatewayRpc(layout, flags, "agents.messages.ack", params)
          );
        }
        return fail(
          "Usage: vanta agents messages list [agentId] | get <id> | ack <id>",
          flags.json
        );
      }
      default:
        return fail(
          "Usage: vanta agents list | show <id> | create <id> | delete <id> | routes | resolve | send | messages",
          flags.json
        );
    }
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  }
}
