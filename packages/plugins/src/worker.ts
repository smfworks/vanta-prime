import readline from "node:readline";
import { pathToFileURL } from "node:url";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: unknown;
  params?: unknown;
}

interface PluginModule {
  activate?: (context: unknown) => unknown;
  deactivate?: () => unknown;
  health?: () => unknown;
  call?: (method: string, params: unknown) => unknown;
  default?: PluginModule;
  [key: string]: unknown;
}

function redirectConsole(): void {
  const write = (level: string, args: unknown[]): void => {
    const text = args
      .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
      .join(" ");
    process.stderr.write(`[plugin ${level}] ${text}\n`);
  };
  console.log = (...args: unknown[]) => write("log", args);
  console.info = (...args: unknown[]) => write("info", args);
  console.debug = (...args: unknown[]) => write("debug", args);
  console.warn = (...args: unknown[]) => write("warn", args);
  console.error = (...args: unknown[]) => write("error", args);
}

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id: number | string | null | undefined, result: unknown): void {
  send({ jsonrpc: "2.0", id: id ?? null, result: result ?? null });
}

function sendError(
  id: number | string | null | undefined,
  message: string,
  code = -32000
): void {
  send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

function asPlugin(mod: PluginModule): PluginModule {
  if (mod.default && typeof mod.default === "object") {
    return { ...mod, ...mod.default };
  }
  return mod;
}

async function invoke(
  plugin: PluginModule,
  method: string,
  params: unknown
): Promise<unknown> {
  switch (method) {
    case "activate": {
      if (typeof plugin.activate === "function") {
        return await plugin.activate(params);
      }
      return { ok: true };
    }
    case "deactivate": {
      if (typeof plugin.deactivate === "function") {
        return await plugin.deactivate();
      }
      return { ok: true };
    }
    case "health": {
      if (typeof plugin.health === "function") {
        const result = await plugin.health();
        if (result && typeof result === "object" && "ok" in (result as object)) {
          return result;
        }
        return { ok: Boolean(result ?? true) };
      }
      return { ok: true };
    }
    default: {
      if (typeof plugin.call === "function") {
        return await plugin.call(method, params);
      }
      const named = plugin[method];
      if (typeof named === "function") {
        return await (named as (params: unknown) => unknown)(params);
      }
      throw new Error(`Plugin does not implement method '${method}'.`);
    }
  }
}

async function main(): Promise<void> {
  redirectConsole();
  const entry = process.argv[2];
  if (!entry) {
    process.stderr.write("Plugin worker requires an entry path argument.\n");
    process.exit(2);
  }

  let plugin: PluginModule;
  try {
    plugin = asPlugin((await import(pathToFileURL(entry).href)) as PluginModule);
  } catch (err: unknown) {
    process.stderr.write(
      `Failed to load plugin entry: ${err instanceof Error ? err.message : String(err)}\n`
    );
    process.exit(1);
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      sendError(null, "Parse error: invalid JSON.", -32700);
      continue;
    }
    if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
      sendError(request.id, "Invalid Request.", -32600);
      continue;
    }
    try {
      const result = await invoke(plugin, request.method, request.params);
      sendResult(request.id, result);
    } catch (err: unknown) {
      sendError(
        request.id,
        err instanceof Error ? err.message : String(err)
      );
    }
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `Plugin worker crashed: ${err instanceof Error ? err.message : String(err)}\n`
  );
  process.exit(1);
});
