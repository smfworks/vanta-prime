import { spawn } from "node:child_process";
import type { CliFlags } from "./args.js";
import {
  fetchConsoleStatus,
  fetchHealth,
  gatewayOrigin,
  isVantaHealth,
} from "./health.js";
import { DEFAULT_PORT, readToken, type HomeLayout } from "./home.js";
import { fail, printJson, printLine } from "./output.js";
import { sleep } from "./proc.js";

export type StartResult = { ok: true; pid: number } | { ok: false; message: string };

export interface ConsoleEndpoint {
  host: string;
  port: number;
  /** The gateway process this home started, if it is alive. */
  pid: number | null;
  /** Where that process listens, if known. */
  recorded: { host: string; port: number } | null;
}

export interface ConsoleDeps {
  startGateway: (host: string, port: number, token: string) => Promise<StartResult>;
  /** Resolves to false when no browser could be opened. */
  openBrowser?: (url: string) => Promise<boolean>;
}

/** How long to wait for a launcher that fails, such as xdg-open without a browser. */
const OPENER_GRACE_MS = 1500;

export function browserCommand(
  url: string,
  platform: NodeJS.Platform = process.platform
): { command: string; args: string[] } {
  if (platform === "darwin") return { command: "open", args: [url] };
  // The empty argument is the window title that `start` expects first.
  if (platform === "win32") return { command: "cmd", args: ["/c", "start", "", url] };
  return { command: "xdg-open", args: [url] };
}

/**
 * The URL carries the operator token, so launcher output is discarded and no
 * error detail is passed on.
 */
export function openInBrowser(url: string): Promise<boolean> {
  const { command, args } = browserCommand(url);
  return new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    const timer = setTimeout(() => resolve(true), OPENER_GRACE_MS);
    const settle = (opened: boolean): void => {
      clearTimeout(timer);
      resolve(opened);
    };
    child.once("error", () => settle(false));
    child.once("exit", (code) => settle(code === 0));
    child.unref();
  });
}

export type GatewayProbe = "vanta" | "other" | "down";

export async function probeGateway(host: string, port: number): Promise<GatewayProbe> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const health = await fetchHealth(host, port);
      if (isVantaHealth(health)) return "vanta";
      // A gateway that is still starting reports only a short status.
      if (health?.status !== "starting" || attempt >= 20) return "other";
    } catch (err: unknown) {
      // A refused connection is a TypeError and a timeout an AbortError.
      // Everything else means that some program answered.
      const { name } = err as Error;
      return name === "TypeError" || name === "AbortError" ? "down" : "other";
    }
    await sleep(100);
  }
}

async function tokenAccepted(host: string, port: number, token: string): Promise<boolean> {
  const response = await fetch(`${gatewayOrigin(host, port)}/auth/ticket`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  await response.body?.cancel();
  return response.ok;
}

/** Opens a connected console. The token must never reach any output. */
export async function cmdConsole(
  layout: HomeLayout,
  flags: CliFlags,
  endpoint: ConsoleEndpoint,
  deps: ConsoleDeps
): Promise<number> {
  const { host, port, recorded } = endpoint;
  let { pid } = endpoint;
  const token = readToken(layout.tokenPath);
  const origin = gatewayOrigin(host, port);
  const url = `${origin}/`;
  if (port === 0) {
    return fail("vanta console needs a fixed port. Use --port with a value from 1 to 65535.", flags.json);
  }

  const found = await probeGateway(host, port);
  let started = false;
  if (found === "other") {
    return fail(
      `Something at ${origin} answers, but it is not a Vanta Prime gateway. Stop that program, or choose another port: vanta console --port ${
        port === DEFAULT_PORT ? DEFAULT_PORT + 1 : DEFAULT_PORT
      }`,
      flags.json
    );
  }
  if (found === "down") {
    if (pid !== null) {
      const elsewhere = recorded && recorded.port !== port;
      return fail(
        elsewhere
          ? `The gateway is already running on port ${recorded.port}, not ${port}. Run 'vanta console' without --port, or 'vanta stop' first.`
          : `The gateway process (PID ${pid}) is running but does not answer at ${origin}. Run 'vanta stop', then 'vanta console'. Logs: ${layout.logPath}`,
        flags.json
      );
    }
    if (!flags.json) printLine(`Starting the gateway at ${origin} ...`);
    const result = await deps.startGateway(host, port, token);
    if (!result.ok) {
      return fail(
        `The gateway did not start. ${result.message}\nRun 'vanta doctor' to find the cause. Logs: ${layout.logPath}`,
        flags.json
      );
    }
    if ((await probeGateway(host, port)) !== "vanta") {
      return fail(`The gateway started but does not answer correctly at ${origin}. Logs: ${layout.logPath}`, flags.json);
    }
    started = true;
    pid = result.pid;
  }

  if (!(await tokenAccepted(host, port, token))) {
    return fail(
      `The gateway at ${origin} does not accept the token in ${layout.tokenPath}. It was started from another home, or before the token was rotated. Run 'vanta stop' and then 'vanta console', or pass the matching --home.`,
      flags.json
    );
  }

  const page = await fetchConsoleStatus(host, port);
  if (!page.available) {
    return fail(
      page.status === 503
        ? "The gateway is running, but the Operator Console is not built. Run 'pnpm --filter @vanta-prime/ui build' in the repository, then 'vanta console' again."
        : `The gateway at ${origin} does not serve the Operator Console (HTTP ${page.status}). Run 'pnpm build' in the repository, then 'vanta stop' and 'vanta console'.`,
      flags.json
    );
  }

  let opened = false;
  if (!flags.noOpen) {
    const open = deps.openBrowser ?? openInBrowser;
    opened = await open(`${url}#token=${encodeURIComponent(token)}`).catch(() => false);
  }

  if (flags.json) {
    printJson({
      ok: true,
      url,
      opened,
      gatewayStarted: started,
      pid,
      home: layout.home,
      tokenPath: layout.tokenPath,
    });
    return 0;
  }
  if (opened) {
    printLine(`Opened the Operator Console at ${url}`);
  } else {
    if (!flags.noOpen) printLine("No browser could be opened. Open this address yourself:");
    printLine(`Operator Console: ${url}`);
    printLine(`Sign in with the gateway token stored in ${layout.tokenPath}`);
  }
  if (pid !== null) {
    printLine("The gateway keeps running in the background. Stop it with 'vanta stop'.");
  }
  return 0;
}
