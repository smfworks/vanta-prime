import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface PluginFixtureOptions {
  id?: string;
  version?: string;
  vantaApi?: string;
  entry?: string;
  runtime?: "process" | "in-process";
  permissions?: {
    capabilities?: string[];
    network?: string[];
    secrets?: string[];
    filesystem?: "none" | "workspace-ro" | "workspace-rw";
  };
  entryContents?: string;
  extraManifest?: Record<string, unknown>;
}

export function sha256Hex(contents: string | Buffer): string {
  return crypto.createHash("sha256").update(contents).digest("hex");
}

export function writePluginFixture(
  root: string,
  options: PluginFixtureOptions = {}
): string {
  const id = options.id ?? "example.web-search";
  const pluginDir = path.join(root, id);
  const entry = options.entry ?? "index.js";
  const entryContents =
    options.entryContents ?? "export function activate() { return true; }\n";
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, "package.json"),
    `${JSON.stringify({ type: "module" }, null, 2)}\n`
  );
  const entryPath = path.join(pluginDir, entry);
  fs.mkdirSync(path.dirname(entryPath), { recursive: true });
  fs.writeFileSync(entryPath, entryContents);
  const manifest = {
    id,
    version: options.version ?? "1.0.0",
    vantaApi: options.vantaApi ?? "^1.0.0",
    entry,
    runtime: options.runtime ?? "process",
    permissions: {
      capabilities: options.permissions?.capabilities ?? ["network.outboundHttp"],
      network: options.permissions?.network ?? ["api.example.com"],
      secrets: options.permissions?.secrets ?? ["SEARCH_API_KEY"],
      filesystem: options.permissions?.filesystem ?? "none",
    },
    integrity: { sha256: sha256Hex(entryContents) },
    ...options.extraManifest,
  };
  fs.writeFileSync(
    path.join(pluginDir, "vanta-plugin.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  return pluginDir;
}
