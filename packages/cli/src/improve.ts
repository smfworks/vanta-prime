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

export async function cmdImproveProbes(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const probeId = rest[0]?.trim();
  try {
    let result: unknown;
    switch (action) {
      case "list":
        result = await gatewayRpc(layout, flags, "improve.probe.list");
        break;
      case "status":
        if (!probeId) return fail("Usage: vanta improve probes status <id>", flags.json);
        result = await gatewayRpc(layout, flags, "improve.probe.status", { probeId });
        break;
      case "kill":
        if (!probeId) return fail("Usage: vanta improve probes kill <id>", flags.json);
        result = await gatewayRpc(layout, flags, "improve.probe.kill", {
          probeId,
          reason: "operator kill switch",
        });
        break;
      case "kill-all":
        result = await gatewayRpc(layout, flags, "improve.probe.killAll", {
          reason: "operator kill switch",
        });
        break;
      default:
        return fail(
          "Usage: vanta improve probes list | status <id> | kill <id> | kill-all",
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

export async function cmdImproveCandidates(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const candidateId = rest[0]?.trim();
  try {
    let result: unknown;
    switch (action) {
      case "list":
        result = await gatewayRpc(layout, flags, "improve.candidates.list");
        break;
      case "get":
        if (!candidateId) {
          return fail("Usage: vanta improve candidates get <id>", flags.json);
        }
        result = await gatewayRpc(layout, flags, "improve.candidates.get", { candidateId });
        break;
      case "reject":
        if (!candidateId) {
          return fail("Usage: vanta improve candidates reject <id>", flags.json);
        }
        result = await gatewayRpc(layout, flags, "improve.candidates.reject", {
          candidateId,
          reason: rest.slice(1).join(" ").trim() || "rejected by operator",
        });
        break;
      default:
        return fail(
          "Usage: vanta improve candidates list | get <id> | reject <id>",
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

export async function cmdImprovePromotions(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const id = rest[0]?.trim();
  try {
    let result: unknown;
    switch (action) {
      case "list":
        result = await gatewayRpc(layout, flags, "improve.promotions.list");
        break;
      case "get":
        if (!id) return fail("Usage: vanta improve promotions get <id>", flags.json);
        result = await gatewayRpc(layout, flags, "improve.promotions.get", { promotionId: id });
        break;
      case "promote":
        if (!id) {
          return fail("Usage: vanta improve promotions promote <candidateId>", flags.json);
        }
        result = await gatewayRpc(layout, flags, "improve.promotions.promote", {
          candidateId: id,
          approvedBy: "operator",
        });
        break;
      case "rollback":
        if (!id) {
          return fail("Usage: vanta improve promotions rollback <promotionId>", flags.json);
        }
        result = await gatewayRpc(layout, flags, "improve.promotions.rollback", {
          promotionId: id,
          reason: rest.slice(1).join(" ").trim() || "manual operator rollback",
          requestedBy: "operator",
        });
        break;
      default:
        return fail(
          "Usage: vanta improve promotions list | get <id> | promote <candidateId> | rollback <promotionId>",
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

export async function cmdImproveLessons(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const lessonId = rest[0]?.trim();
  const query = rest.join(" ").trim();
  try {
    let result: unknown;
    switch (action) {
      case "list":
        result = await gatewayRpc(layout, flags, "improve.lessons.list");
        break;
      case "search":
        if (!query) {
          return fail("Usage: vanta improve lessons search <query>", flags.json);
        }
        result = await gatewayRpc(layout, flags, "improve.lessons.search", { query });
        break;
      case "get":
        if (!lessonId) return fail("Usage: vanta improve lessons get <id>", flags.json);
        result = await gatewayRpc(layout, flags, "improve.lessons.get", { lessonId });
        break;
      case "archive":
        if (!lessonId) {
          return fail("Usage: vanta improve lessons archive <id>", flags.json);
        }
        result = await gatewayRpc(layout, flags, "improve.lessons.archive", {
          lessonId,
          reason: rest.slice(1).join(" ").trim() || "archived by operator",
        });
        break;
      default:
        return fail(
          "Usage: vanta improve lessons list | search <query> | get <id> | archive <id>",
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
