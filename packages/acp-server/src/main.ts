#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  WebSocketGatewayClient,
  createAcpServer,
} from "./acp.js";

function main(): void {
  const host = process.env.VANTA_HOST ?? "127.0.0.1";
  const port = process.env.VANTA_PORT ?? "18789";
  const workspace = path.resolve(process.env.VANTA_WORKSPACE ?? "./workspace");

  let token = process.env.VANTA_GATEWAY_TOKEN;
  if (!token) {
    try {
      token = fs
        .readFileSync(path.join(workspace, ".gateway-token"), "utf8")
        .trim();
    } catch {
      // No token file; connect without a token and let the gateway decide.
    }
  }

  const url =
    process.env.VANTA_GATEWAY_URL ??
    `ws://${host}:${port}/${token ? `?token=${encodeURIComponent(token)}` : ""}`;

  const gateway = new WebSocketGatewayClient(url);
  const server = createAcpServer({
    gateway,
    write: (line) => process.stdout.write(`${line}\n`),
  });

  const stream = server.attachStream(process.stdin);
  console.error("[Vanta ACP] stdio server ready");

  const shutdown = (): void => {
    stream.close();
    server.close();
    gateway.close();
    process.exit(0);
  };
  process.stdin.on("end", shutdown);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main();
