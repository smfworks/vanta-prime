#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createGateway } from "./server.js";

async function main(): Promise<void> {
  const host = process.env.VANTA_HOST ?? "127.0.0.1";
  const port = Number(process.env.VANTA_PORT ?? 4110);
  const workspaceRoot = path.resolve(process.env.VANTA_WORKSPACE ?? "./workspace");

  let token = process.env.VANTA_GATEWAY_TOKEN;
  let ephemeral = false;
  if (!token) {
    token = crypto.randomBytes(24).toString("hex");
    ephemeral = true;
  }

  fs.mkdirSync(workspaceRoot, { recursive: true });

  if (ephemeral) {
    const tokenPath = path.join(workspaceRoot, ".gateway-token");
    fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(tokenPath, 0o600);
    } catch {
      // best effort
    }
    console.log(`[Vanta Prime] Ephemeral gateway token written to ${tokenPath}`);
  }

  const handle = await createGateway({ host, port, workspaceRoot, token });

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
