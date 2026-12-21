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
  params: Record<string, unknown> = {},
  timeoutMs = 15_000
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

function formatPreview(preview: {
  status?: string;
  diffStat?: string;
  unifiedDiff?: string;
  commits?: Array<{ sha: string; subject: string }>;
  remote?: string | null;
  ref?: string | null;
  branch?: string;
}): string {
  const commits =
    preview.commits && preview.commits.length > 0
      ? preview.commits.map((item) => `${item.sha} ${item.subject}`).join("\n")
      : "(none)";
  return [
    `branch: ${preview.branch ?? "(unknown)"}`,
    `remote: ${preview.remote ?? "(none)"}`,
    `ref: ${preview.ref ?? "(none)"}`,
    "",
    "status:",
    preview.status || "(clean)",
    "",
    "diff --stat:",
    preview.diffStat || "(no changes)",
    "",
    "commits:",
    commits,
    "",
    "unified diff:",
    preview.unifiedDiff || "(no textual diff)",
  ].join("\n");
}

export async function cmdVcs(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  try {
    if (action === "worktrees") {
      const sub = rest[0]?.trim() ?? "";
      if (sub === "list") {
        const result = await gatewayRpc(layout, flags, "vcs.worktree.list");
        if (flags.json) printJson(result);
        else printLine(JSON.stringify(result, null, 2));
        return 0;
      }
      if (sub === "diff") {
        const runId = rest[1]?.trim();
        if (!runId) return fail("Usage: vanta vcs worktrees diff <runId>", flags.json);
        const result = await gatewayRpc(layout, flags, "vcs.worktree.diff", { runId });
        if (flags.json) printJson(result);
        else printLine(formatPreview(result as Parameters<typeof formatPreview>[0]));
        return 0;
      }
      if (sub === "remove") {
        const runId = rest[1]?.trim();
        if (!runId) return fail("Usage: vanta vcs worktrees remove <runId>", flags.json);
        const result = await gatewayRpc(layout, flags, "vcs.worktree.remove", { runId });
        if (flags.json) printJson(result);
        else printLine(JSON.stringify(result, null, 2));
        return 0;
      }
      return fail(
        "Usage: vanta vcs worktrees list | diff <runId> | remove <runId>",
        flags.json
      );
    }

    if (action === "push") {
      const runId = rest[0]?.trim();
      if (!runId) {
        return fail("Usage: vanta vcs push <runId> [remote] [ref]", flags.json);
      }
      const remote = rest[1]?.trim();
      const ref = rest[2]?.trim();
      const preview = await gatewayRpc(
        layout,
        flags,
        "vcs.worktree.diff",
        {
          runId,
          ...(remote ? { remote } : {}),
          ...(ref ? { ref } : {}),
        },
        30_000
      );
      if (!flags.json) {
        printLine("Diff-first push preview:");
        printLine(formatPreview(preview as Parameters<typeof formatPreview>[0]));
      }
      const result = await gatewayRpc(
        layout,
        flags,
        "vcs.remotePush",
        {
          runId,
          ...(remote ? { remote } : {}),
          ...(ref ? { ref } : {}),
        },
        120_000
      );
      if (flags.json) printJson({ preview, result });
      else printLine(JSON.stringify(result, null, 2));
      return 0;
    }

    return fail(
      "Usage: vanta vcs worktrees list | diff <runId> | remove <runId> | vanta vcs push <runId>",
      flags.json
    );
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  }
}
