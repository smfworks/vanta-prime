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
      }, 10_000);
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

export async function cmdPersistent(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const sessionId = rest[0]?.trim();
  try {
    let result: unknown;
    switch (action) {
      case "list":
        result = await gatewayRpc(layout, flags, "persistent.list");
        break;
      case "status":
        if (!sessionId) return fail("Usage: vanta persistent status <sessionId>", flags.json);
        result = await gatewayRpc(layout, flags, "persistent.status", { sessionId });
        break;
      case "pause":
        if (!sessionId) return fail("Usage: vanta persistent pause <sessionId>", flags.json);
        result = await gatewayRpc(layout, flags, "persistent.pause", { sessionId });
        break;
      case "resume":
        if (!sessionId) return fail("Usage: vanta persistent resume <sessionId>", flags.json);
        result = await gatewayRpc(layout, flags, "persistent.resume", { sessionId });
        break;
      case "stop":
        if (!sessionId) return fail("Usage: vanta persistent stop <sessionId>", flags.json);
        result = await gatewayRpc(layout, flags, "persistent.stop", { sessionId });
        break;
      case "plan": {
        if (!sessionId) return fail("Usage: vanta persistent plan <sessionId>", flags.json);
        const run = (await gatewayRpc(layout, flags, "persistent.status", {
          sessionId,
        })) as { taskLedger?: unknown };
        result = run.taskLedger ?? { planSummary: "", steps: [] };
        break;
      }
      case "checkpoints":
        if (!sessionId) {
          return fail("Usage: vanta persistent checkpoints <sessionId>", flags.json);
        }
        result = await gatewayRpc(layout, flags, "persistent.checkpoints", { sessionId });
        break;
      case "rollback": {
        if (!sessionId || flags.round === undefined) {
          return fail(
            "Usage: vanta persistent rollback <sessionId> --round <n>",
            flags.json
          );
        }
        result = await gatewayRpc(layout, flags, "persistent.rollback", {
          sessionId,
          round: flags.round,
        });
        break;
      }
      default:
        return fail(
          "Usage: vanta persistent list | status <sessionId> | pause <sessionId> | resume <sessionId> | stop <sessionId> | plan <sessionId> | checkpoints <sessionId> | rollback <sessionId> --round <n>",
          flags.json
        );
    }
    if (flags.json) {
      printJson(result);
      return 0;
    }
    printLine(JSON.stringify(result, null, 2));
    return 0;
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  }
}
