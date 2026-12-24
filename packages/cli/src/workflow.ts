import { cmdBots } from "./bots.js";
import type { CliFlags } from "./args.js";
import { DEFAULT_PORT, isInitialized, readToken, type HomeLayout } from "./home.js";
import { fail, printJson, printLine } from "./output.js";

function requireInitialized(layout: HomeLayout, json: boolean): number | null {
  if (isInitialized(layout)) return null;
  return fail(`Vanta Prime is not initialized at ${layout.home}. Run 'vanta init' first.`, json);
}

function parseInputValue(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

export function collectWorkflowInputs(flags: CliFlags): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  if (flags.inputsJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(flags.inputsJson) as unknown;
    } catch {
      throw new Error("Invalid --inputs-json payload.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("--inputs-json must be a JSON object.");
    }
    Object.assign(inputs, parsed as Record<string, unknown>);
  }
  for (const entry of flags.inputs) {
    const eq = entry.indexOf("=");
    if (eq <= 0) {
      throw new Error(`Invalid --input '${entry}'. Use key=val.`);
    }
    inputs[entry.slice(0, eq)] = parseInputValue(entry.slice(eq + 1));
  }
  return inputs;
}

async function gatewayRpc(
  layout: HomeLayout,
  flags: CliFlags,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15_000
): Promise<unknown> {
  const token = readToken(layout.tokenPath);
  const port = flags.port ?? DEFAULT_PORT;
  const ws = new WebSocket(`ws://${flags.host}:${port}/?token=${encodeURIComponent(token)}`);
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
      }, timeoutMs);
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

export async function cmdWorkflow(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  try {
    if (flags.agent) {
      if (action === "validate") throw Error("Use workflow validate without --agent.");
      const inputs = collectWorkflowInputs(flags);
      return cmdBots(layout, flags, action, [], {
        method: "botWorkflows." + action,
        params: {
          botId: flags.agent,
          workflowId: rest[0],
          runId: rest[0],
          inputs,
          defaultInputs: inputs,
        },
      });
    }
    if (["bind", "unbind"].includes(action)) throw Error("Specify --agent <bot-id>.");
    let result: unknown;
    switch (action) {
      case "list":
        result = await gatewayRpc(layout, flags, "workflows.discover");
        break;
      case "validate": {
        const file = rest[0]?.trim();
        if (!file) return fail("Usage: vanta workflow validate <file>", flags.json);
        const inputs = collectWorkflowInputs(flags);
        result = await gatewayRpc(layout, flags, "workflows.validate", {
          path: file,
          ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
        });
        break;
      }
      case "run": {
        const file = rest[0]?.trim();
        if (!file) {
          return fail(
            "Usage: vanta workflow run <file> [--input key=val | --inputs-json ...]",
            flags.json
          );
        }
        result = await gatewayRpc(
          layout,
          flags,
          "workflows.run",
          { path: file, inputs: collectWorkflowInputs(flags) },
          60_000
        );
        break;
      }
      case "runs":
        result = await gatewayRpc(layout, flags, "workflows.listRuns");
        break;
      case "status": {
        const runId = rest[0]?.trim();
        if (!runId) return fail("Usage: vanta workflow status <runId>", flags.json);
        result = await gatewayRpc(layout, flags, "workflows.status", { runId });
        break;
      }
      default:
        return fail(
          "Usage: vanta workflow list | validate <file> | run <file> | runs | status <runId>",
          flags.json
        );
    }

    if (action === "validate") {
      const validated = result as { ok?: boolean; errors?: Array<{ message: string }> };
      if (flags.json) {
        printJson(result);
      } else if (validated.ok) {
        printLine("Workflow is valid.");
      } else {
        printLine(
          (validated.errors ?? []).map((error) => error.message).join("\n") ||
            "Workflow validation failed."
        );
      }
      return validated.ok ? 0 : 1;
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
