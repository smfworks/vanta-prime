import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PluginError } from "./errors.js";

export interface WorkerLaunch {
  command: string;
  args: string[];
}

function pluginsPackageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

function resolveTsxImport(): string | undefined {
  try {
    const require = createRequire(import.meta.url);
    return require.resolve("tsx");
  } catch {
    const fallback = path.resolve(pluginsPackageRoot(), "../../node_modules/tsx/dist/esm/index.mjs");
    return fs.existsSync(fallback) ? fallback : undefined;
  }
}

export function resolveWorkerLaunch(entryPath: string, maxOldSpaceMb: number): WorkerLaunch {
  const root = pluginsPackageRoot();
  const distWorker = path.join(root, "dist", "worker.js");
  const srcWorker = path.join(root, "src", "worker.ts");
  const heap = `--max-old-space-size=${maxOldSpaceMb}`;

  if (fs.existsSync(distWorker)) {
    return {
      command: process.execPath,
      args: [heap, distWorker, entryPath],
    };
  }

  if (fs.existsSync(srcWorker)) {
    const tsx = resolveTsxImport();
    if (!tsx) {
      throw new PluginError(
        "PLUGIN_HOST_FAILED",
        "Plugin worker is not built and tsx is unavailable. Run 'pnpm build'."
      );
    }
    return {
      command: process.execPath,
      args: [heap, "--import", tsx, srcWorker, entryPath],
    };
  }

  throw new PluginError(
    "PLUGIN_HOST_FAILED",
    "Plugin worker entry was not found. Run 'pnpm build'."
  );
}
