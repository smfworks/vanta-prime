#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createGateway } from "./server.js";

function optionalPath(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? path.resolve(trimmed) : undefined;
}

async function main(): Promise<void> {
  const home = optionalPath(process.env.VANTA_HOME);
  const host = process.env.VANTA_HOST ?? "127.0.0.1";
  const port = Number(process.env.VANTA_PORT ?? 18789);
  const workspaceRoot = path.resolve(
    process.env.VANTA_WORKSPACE ??
      (home ? path.join(home, "workspace") : "./workspace")
  );

  let token = process.env.VANTA_GATEWAY_TOKEN;
  let ephemeral = false;
  if (!token && home) {
    try {
      token = fs.readFileSync(path.join(home, "gateway.token"), "utf8").trim();
    } catch {
      // Fall through to ephemeral generation when the home token is missing.
    }
  }
  if (!token) {
    token = crypto.randomBytes(24).toString("hex");
    ephemeral = true;
  }

  fs.mkdirSync(workspaceRoot, { recursive: true });

  if (ephemeral) {
    const tokenPath = home
      ? path.join(home, "gateway.token")
      : path.join(workspaceRoot, ".gateway-token");
    fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(tokenPath, 0o600);
    } catch {
      // best effort
    }
    console.log(`[Vanta Prime] Ephemeral gateway token written to ${tokenPath}`);
  }

  const handle = await createGateway({
    host,
    port,
    workspaceRoot,
    token,
    auditDbPath:
      optionalPath(process.env.VANTA_AUDIT_DB) ??
      (home ? path.join(home, "data", "audit.sqlite") : undefined),
    sourcesDbPath:
      optionalPath(process.env.VANTA_SOURCES_DB) ??
      (home ? path.join(home, "data", "sources.sqlite") : undefined),
    settingsPath:
      optionalPath(process.env.VANTA_SETTINGS_PATH) ??
      (home ? path.join(home, "settings.json") : undefined),
    homeDir: home,
    bundledSkillsDir: optionalPath(process.env.VANTA_BUNDLED_SKILLS),
    userSkillsDir: optionalPath(process.env.VANTA_USER_SKILLS),
    agentSkillsDir: optionalPath(process.env.VANTA_AGENT_SKILLS_DIR),
    pluginsDir:
      optionalPath(process.env.VANTA_PLUGINS_DIR) ??
      (home ? path.join(home, "plugins") : undefined),
    memoryDbPath:
      optionalPath(process.env.VANTA_MEMORY_DB) ??
      (home ? path.join(home, "data", "vanta.db") : undefined),
    allowedOrigins: (process.env.VANTA_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0),
  });

  console.log(`[Vanta Prime] Gateway listening on ws://${host}:${handle.port}`);
  console.log(`[Vanta Prime] Workspace root: ${workspaceRoot}`);
  console.log(
    "[Vanta Prime] Security posture: ALL capability selectors OFF by default"
  );

  const shutdown = (): void => {
    void handle.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err: unknown) => {
  console.error(
    "[Vanta Prime] Gateway failed to start:",
    err instanceof Error ? err.message : err
  );
  process.exit(1);
});
export * from "./botApi.js";
