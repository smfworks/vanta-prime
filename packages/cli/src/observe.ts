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

export async function cmdObserve(
  layout: HomeLayout,
  flags: CliFlags,
  action: string
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  try {
    switch (action) {
      case "timeline": {
        const params: Record<string, unknown> = {};
        if (flags.run) params.runId = flags.run;
        if (flags.agent) params.agentId = flags.agent;
        if (flags.run) {
          return printResult(
            flags,
            await gatewayRpc(layout, flags, "observability.timeline.getRun", {
              runId: flags.run,
            })
          );
        }
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "observability.timeline.list", params)
        );
      }
      case "costs": {
        const params: Record<string, unknown> = {};
        if (flags.agent) params.agentId = flags.agent;
        if (flags.since) params.since = flags.since;
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "observability.usage.summary", params)
        );
      }
      default:
        return fail("Usage: vanta observe timeline [--run id] [--agent id] | costs [--agent id] [--since iso]", flags.json);
    }
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  }
}
