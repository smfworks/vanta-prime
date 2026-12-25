import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { CliFlags } from "./args.js";
import { DEFAULT_PORT, isInitialized, readToken, type HomeLayout } from "./home.js";
import { fail, printJson, printLine } from "./output.js";
import { repoRoot } from "./proc.js";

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

function printResult(flags: CliFlags, result: unknown, text: string): number {
  if (flags.json) {
    printJson(result);
    return 0;
  }
  printLine(text);
  return 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function formatGates(gates: Record<string, unknown> | undefined): string {
  if (!gates) return "Gates: unavailable";
  return [
    `Self-modify gate: ${String(gates.verifyStatus ?? "unknown")}`,
    `Regression fixtures: ${String(gates.regressions ?? "—")} / ${String(gates.fixtureCount ?? "—")}`,
    `Probe: ${String(gates.probeStatus ?? "—")}`,
    `Judge: ${gates.judgeStatus === "reject" ? "reject-only veto" : "none"}`,
    `Human approval required: yes`,
  ].join("\n");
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
  const normalized = action === "show" ? "get" : action;
  try {
    switch (normalized) {
      case "list": {
        const result = await gatewayRpc(layout, flags, "improve.candidates.list");
        const candidates = Array.isArray(asRecord(result).candidates)
          ? (asRecord(result).candidates as Array<Record<string, unknown>>)
          : [];
        const text =
          candidates.length === 0
            ? "No improve candidates."
            : candidates
                .map(
                  (row) =>
                    `${String(row.candidateId)}  ${String(row.status)}  ${String(row.targetPath)}`
                )
                .join("\n");
        return printResult(flags, result, text);
      }
      case "get": {
        if (!candidateId) {
          return fail("Usage: vanta improve candidates show <id>", flags.json);
        }
        const result = await gatewayRpc(layout, flags, "improve.candidates.get", {
          candidateId,
        });
        const view = asRecord(result);
        const candidate = asRecord(view.candidate);
        const text = [
          `Candidate ${String(candidate.candidateId ?? candidateId)}`,
          `Status: ${String(candidate.status ?? "")}`,
          `Target: ${String(candidate.targetPath ?? "")}`,
          formatGates(asRecord(view.gates)),
          "",
          String(view.diffPreview ?? ""),
        ].join("\n");
        return printResult(flags, result, text);
      }
      case "reject": {
        if (!candidateId) {
          return fail("Usage: vanta improve candidates reject <id>", flags.json);
        }
        const result = await gatewayRpc(layout, flags, "improve.candidates.reject", {
          candidateId,
          reason: rest.slice(1).join(" ").trim() || "rejected by operator",
        });
        return printResult(
          flags,
          result,
          `Rejected candidate ${candidateId}.`
        );
      }
      case "approve": {
        if (!candidateId) {
          return fail("Usage: vanta improve candidates approve <id>", flags.json);
        }
        const result = await gatewayRpc(layout, flags, "improve.promotions.promote", {
          candidateId,
          approvedBy: "operator",
        });
        const promotion = asRecord(asRecord(result).promotion);
        return printResult(
          flags,
          result,
          `Approved ${candidateId} into ${String(promotion.status ?? "shadow")} as ${String(promotion.promotionId ?? "")}.`
        );
      }
      default:
        return fail(
          "Usage: vanta improve candidates list | show <id> | approve <id> | reject <id>",
          flags.json
        );
    }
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
  const normalized =
    action === "show" ? "get" : action === "approve" ? "promote" : action;
  try {
    switch (normalized) {
      case "list": {
        const result = await gatewayRpc(layout, flags, "improve.promotions.list");
        const promotions = Array.isArray(asRecord(result).promotions)
          ? (asRecord(result).promotions as Array<Record<string, unknown>>)
          : [];
        const text =
          promotions.length === 0
            ? "No promotion records."
            : promotions
                .map(
                  (row) =>
                    `${String(row.promotionId)}  ${String(row.status)}  ${String(row.targetPath)}`
                )
                .join("\n");
        return printResult(flags, result, text);
      }
      case "get": {
        if (!id) return fail("Usage: vanta improve promotions show <id>", flags.json);
        const result = await gatewayRpc(layout, flags, "improve.promotions.get", {
          promotionId: id,
        });
        const view = asRecord(result);
        const promotion = asRecord(view.promotion);
        const text = [
          `Promotion ${String(promotion.promotionId ?? id)}`,
          `Status: ${String(promotion.status ?? "")}`,
          `Candidate: ${String(promotion.candidateId ?? "")}`,
          `Target: ${String(promotion.targetPath ?? "")}`,
          formatGates(asRecord(view.gates)),
          "",
          String(view.diffPreview ?? ""),
        ].join("\n");
        return printResult(flags, result, text);
      }
      case "promote": {
        if (!id) {
          return fail("Usage: vanta improve promotions approve <candidateId>", flags.json);
        }
        const result = await gatewayRpc(layout, flags, "improve.promotions.promote", {
          candidateId: id,
          approvedBy: "operator",
        });
        const promotion = asRecord(asRecord(result).promotion);
        return printResult(
          flags,
          result,
          `Promoted ${id} into ${String(promotion.status ?? "shadow")} as ${String(promotion.promotionId ?? "")}.`
        );
      }
      case "rollback": {
        if (!id) {
          return fail("Usage: vanta improve promotions rollback <promotionId>", flags.json);
        }
        const result = await gatewayRpc(layout, flags, "improve.promotions.rollback", {
          promotionId: id,
          reason: rest.slice(1).join(" ").trim() || "manual operator rollback",
          requestedBy: "operator",
        });
        return printResult(flags, result, `Rolled back promotion ${id}.`);
      }
      default:
        return fail(
          "Usage: vanta improve promotions list | show <id> | approve <candidateId> | reject <candidateId> | rollback <promotionId>",
          flags.json
        );
    }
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
  const normalized = action === "show" ? "get" : action;
  try {
    switch (normalized) {
      case "list": {
        const result = await gatewayRpc(layout, flags, "improve.lessons.list");
        const lessons = Array.isArray(asRecord(result).lessons)
          ? (asRecord(result).lessons as Array<Record<string, unknown>>)
          : [];
        const text =
          lessons.length === 0
            ? "No suggest-only lessons."
            : lessons
                .map((row) => {
                  const refs = Array.isArray(row.evidenceRefs)
                    ? (row.evidenceRefs as Array<Record<string, unknown>>)
                    : [];
                  return `${String(row.lessonId)}  ${String(row.status)}  ${String(row.title)}  ${String(refs[0]?.evidenceSha256 ?? "")}`;
                })
                .join("\n");
        return printResult(flags, result, `${text}\nUntrusted advisory data.`);
      }
      case "search": {
        if (!query) {
          return fail("Usage: vanta improve lessons search <query>", flags.json);
        }
        const result = await gatewayRpc(layout, flags, "improve.lessons.search", { query });
        return printResult(flags, result, JSON.stringify(result, null, 2));
      }
      case "get": {
        if (!lessonId) return fail("Usage: vanta improve lessons show <id>", flags.json);
        const result = await gatewayRpc(layout, flags, "improve.lessons.get", { lessonId });
        const lesson = asRecord(asRecord(result).lesson);
        const refs = Array.isArray(lesson.evidenceRefs)
          ? (lesson.evidenceRefs as Array<Record<string, unknown>>)
          : [];
        const text = [
          `Lesson ${String(lesson.lessonId ?? lessonId)} (suggest-only, untrusted)`,
          String(lesson.title ?? ""),
          String(lesson.guidance ?? ""),
          "Bound evidenceSha256:",
          ...refs.map((ref) => `  ${String(ref.evidenceId)}  ${String(ref.evidenceSha256)}`),
        ].join("\n");
        return printResult(flags, result, text);
      }
      case "archive":
        if (!lessonId) {
          return fail("Usage: vanta improve lessons archive <id>", flags.json);
        }
        return printResult(
          flags,
          await gatewayRpc(layout, flags, "improve.lessons.archive", {
            lessonId,
            reason: rest.slice(1).join(" ").trim() || "archived by operator",
          }),
          `Archived lesson ${lessonId}.`
        );
      default:
        return fail(
          "Usage: vanta improve lessons list | search <query> | show <id> | archive <id>",
          flags.json
        );
    }
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  }
}

export async function cmdImproveEvidence(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const evidenceId = rest[0]?.trim();
  const normalized = action === "show" || action === "get" ? "get" : action;
  try {
    switch (normalized) {
      case "list": {
        const result = await gatewayRpc(layout, flags, "evidence.list");
        const rows = Array.isArray(asRecord(result).evidence)
          ? (asRecord(result).evidence as Array<Record<string, unknown>>)
          : [];
        const text =
          rows.length === 0
            ? "No evidence bundles."
            : rows
                .map((row) => {
                  const record = asRecord(row.record);
                  return `${String(record.evidenceId)}  ${String(record.failureClass ?? "unclassified")}  ${String(record.evidenceSha256)}`;
                })
                .join("\n");
        return printResult(flags, result, `${text}\nUntrusted evidence data.`);
      }
      case "get": {
        if (!evidenceId) return fail("Usage: vanta improve evidence show <id>", flags.json);
        const result = await gatewayRpc(layout, flags, "evidence.get", { evidenceId });
        const record = asRecord(asRecord(result).record);
        const text = [
          `Evidence ${String(record.evidenceId ?? evidenceId)} (untrusted data)`,
          `evidenceSha256: ${String(record.evidenceSha256 ?? "")}`,
          `Failure class: ${String(record.failureClass ?? "unclassified")}`,
          `Source: ${String(record.source ?? "")}`,
          String(record.summary ?? ""),
        ].join("\n");
        return printResult(flags, result, text);
      }
      default:
        return fail("Usage: vanta improve evidence list | show <id>", flags.json);
    }
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  }
}

export function resolveDemoRunner(
  scriptPath: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): { command: string; args: string[] } {
  const ext = path.extname(scriptPath).toLowerCase();
  if (ext === ".ps1") {
    return platform === "win32"
      ? {
          command: "powershell.exe",
          args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
        }
      : { command: "pwsh", args: ["-NoProfile", "-File", scriptPath] };
  }
  if (ext === ".cmd" || ext === ".bat") {
    return {
      command: env.ComSpec || env.COMSPEC || "cmd.exe",
      args: ["/d", "/s", "/c", scriptPath],
    };
  }
  return { command: "bash", args: [scriptPath] };
}

export function resolveDemoScript(
  rootDir: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const demoDir = path.join(rootDir, "demos", "d5-recursive-improvement");
  const candidates =
    platform === "win32"
      ? ["run.ps1", "run.cmd", "run.bat", "run.sh"]
      : ["run.sh", "run.ps1"];
  for (const name of candidates) {
    const candidate = path.join(demoDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export async function cmdImproveDemo(flags: CliFlags): Promise<number> {
  const script = resolveDemoScript(repoRoot());
  if (!script) {
    return fail(
      "Demo D5 script was not found. Run this command from a Vanta Prime checkout after pnpm build.",
      flags.json
    );
  }
  const runner = resolveDemoRunner(script);
  const child = spawn(runner.command, runner.args, {
    cwd: repoRoot(),
    stdio: flags.json ? ["ignore", "pipe", "pipe"] : "inherit",
    env: process.env,
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  if (flags.json) {
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
    });
  }
  let spawnError: NodeJS.ErrnoException | null = null;
  const status = await new Promise<number>((resolve) => {
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", (err: NodeJS.ErrnoException) => {
      spawnError = err;
      resolve(1);
    });
  });
  if (spawnError) {
    const errCode = (spawnError as NodeJS.ErrnoException).code;
    const message =
      errCode === "ENOENT" && runner.command === "bash" && process.platform === "win32"
        ? "Demo D5 requires bash (Git Bash or WSL) on Windows because only run.sh is present."
        : `Failed to launch demo runner '${runner.command}': ${(spawnError as Error).message}`;
    if (flags.json) {
      printJson({
        ok: false,
        demo: "d5-recursive-improvement",
        status: 1,
        stdout,
        stderr: stderr ? `${stderr}\n${message}` : message,
      });
      return 1;
    }
    return fail(message, false);
  }
  if (flags.json) {
    printJson({
      ok: status === 0,
      demo: "d5-recursive-improvement",
      status,
      stdout,
      stderr,
    });
  }
  return status;
}
