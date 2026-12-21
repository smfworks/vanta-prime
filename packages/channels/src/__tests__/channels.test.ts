import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  CHANNEL_CAPABILITY_DENIED,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { hmacSha256Hex } from "../hmac.js";
import { ChannelError } from "../errors.js";
import { ChannelManager } from "../manager.js";
import type { ChannelAdapterKind, ChannelConfig } from "../types.js";

interface CapturedRequest {
  url: string;
  method: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const homes: string[] = [];
const servers: http.Server[] = [];
const audits: AuditLog[] = [];

afterEach(async () => {
  while (audits.length > 0) {
    audits.pop()?.close();
  }
  while (servers.length > 0) {
    const server = servers.pop();
    if (!server) continue;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (homes.length > 0) {
    const dir = homes.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function listen(
  handler: http.RequestListener
): Promise<{ server: http.Server; url: string; port: number }> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unable to bind mock channel server."));
        return;
      }
      resolve({
        server,
        url: `http://127.0.0.1:${address.port}`,
        port: address.port,
      });
    });
    server.on("error", reject);
  });
}

function collectBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function mockAdapterServer(): Promise<{
  url: string;
  requests: CapturedRequest[];
}> {
  const requests: CapturedRequest[] = [];
  const { url } = await listen(async (req, res) => {
    const body = await collectBody(req);
    requests.push({
      url: req.url ?? "/",
      method: req.method ?? "GET",
      headers: req.headers,
      body,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  return { url, requests };
}

function makeWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-channels-"));
  homes.push(dir);
  return dir;
}

function channelConfig(
  adapter: ChannelAdapterKind,
  outboundUrl: string,
  overrides: Partial<ChannelConfig> = {}
): ChannelConfig {
  return {
    id: overrides.id ?? adapter,
    adapter,
    enabled: true,
    recipientAllowlist: overrides.recipientAllowlist ?? ["room-1"],
    allowedCapabilities: overrides.allowedCapabilities ?? [],
    outboundUrl,
    declaredHosts: ["127.0.0.1"],
    secretRef: "none",
    inboundSecretRef: "none",
    ...overrides,
  };
}

function makeManager(input: {
  workspace: string;
  channels: ChannelConfig[];
  approval?: "ask" | "allow";
  enableSend?: boolean;
  lockdown?: boolean;
  requestApproval?: (request: { argsSha256: string }) => Promise<boolean>;
  extraCaps?: Parameters<typeof applySettingsPatch>[1];
}): { manager: ChannelManager; policy: PolicyEngine; audit: AuditLog; settings: VantaSecuritySettings } {
  let settings = loadDefaultSettings(input.workspace);
  if (input.enableSend !== false) {
    settings = applySettingsPatch(
      settings,
      {
        capabilities: {
          "channels.externalSend": {
            enabled: true,
            approval: input.approval ?? "allow",
          },
          ...(input.extraCaps?.capabilities ?? {}),
        },
      },
      input.workspace
    );
  } else if (input.extraCaps) {
    settings = applySettingsPatch(settings, input.extraCaps, input.workspace);
  }
  const audit = new AuditLog(path.join(input.workspace, "audit.sqlite"));
  audits.push(audit);
  const policy = new PolicyEngine(settings, { audit });
  const manager = new ChannelManager({
    workspaceRoot: input.workspace,
    settings: () => settings,
    policy,
    audit,
    channels: input.channels,
    isLockdown: () => input.lockdown === true,
    requestApproval: input.requestApproval
      ? async (request) => input.requestApproval!({ argsSha256: request.argsSha256 })
      : undefined,
  });
  return { manager, policy, audit, settings };
}

describe("channel adapters", () => {
  for (const adapter of ["webhook", "slack", "discord"] as const) {
    it(`sends through the ${adapter} adapter to an allowlisted recipient and records a receipt`, async () => {
      const mock = await mockAdapterServer();
      const workspace = makeWorkspace();
      const outboundUrl =
        adapter === "discord" ? `${mock.url}/api/v10` : `${mock.url}/${adapter}`;
      const { manager, audit } = makeManager({
        workspace,
        channels: [channelConfig(adapter, outboundUrl)],
      });

      const receipt = await manager.send({
        channelId: adapter,
        recipient: "room-1",
        text: `hello from ${adapter}`,
        citationCount: 2,
        artifactSha256s: ["a".repeat(64)],
      });

      expect(receipt.outcome).toBe("ok");
      expect(receipt.code).toBe("CHANNEL_SEND_OK");
      expect(receipt.messageSha256).toBe(
        crypto.createHash("sha256").update(`hello from ${adapter}`).digest("hex")
      );
      expect(mock.requests).toHaveLength(1);
      expect(mock.requests[0]?.method).toBe("POST");
      expect(manager.listReceipts(adapter)).toHaveLength(1);
      expect(audit.listAll().some((entry) => entry.code === "CHANNEL_SEND_OK")).toBe(true);
      expect(audit.verifyChain().ok).toBe(true);
    });

    it(`blocks a non-allowlisted ${adapter} recipient before any HTTP call`, async () => {
      const mock = await mockAdapterServer();
      const workspace = makeWorkspace();
      const outboundUrl =
        adapter === "discord" ? `${mock.url}/api/v10` : `${mock.url}/${adapter}`;
      const { manager, audit } = makeManager({
        workspace,
        channels: [channelConfig(adapter, outboundUrl)],
      });

      await expect(
        manager.send({
          channelId: adapter,
          recipient: "not-allowed",
          text: "should not send",
        })
      ).rejects.toMatchObject({ code: "CHANNEL_RECIPIENT_DENIED" });

      expect(mock.requests).toHaveLength(0);
      expect(
        audit.listAll().some((entry) => entry.code === "CHANNEL_RECIPIENT_DENIED")
      ).toBe(true);
      expect(manager.listReceipts(adapter)[0]?.outcome).toBe("denied");
      expect(audit.verifyChain().ok).toBe(true);
    });
  }

  it("blocks outbound send when channels.externalSend is denied", async () => {
    const mock = await mockAdapterServer();
    const workspace = makeWorkspace();
    const { manager, audit } = makeManager({
      workspace,
      channels: [channelConfig("webhook", `${mock.url}/hook`)],
      enableSend: false,
    });
    await expect(
      manager.send({ channelId: "webhook", recipient: "room-1", text: "nope" })
    ).rejects.toBeInstanceOf(ChannelError);
    expect(mock.requests).toHaveLength(0);
    expect(audit.listAll().some((entry) => entry.code === "CHANNEL_SEND_DENIED")).toBe(true);
  });

  it("blocks outbound send under Integrity Lockdown", async () => {
    const mock = await mockAdapterServer();
    const workspace = makeWorkspace();
    const { manager } = makeManager({
      workspace,
      channels: [channelConfig("webhook", `${mock.url}/hook`)],
      lockdown: true,
    });
    await expect(
      manager.send({ channelId: "webhook", recipient: "room-1", text: "nope" })
    ).rejects.toMatchObject({ code: "INTEGRITY_LOCKDOWN" });
    expect(mock.requests).toHaveLength(0);
  });

  it("requires ApprovalBroker approval bound to argsSha256 when posture is ask", async () => {
    const mock = await mockAdapterServer();
    const workspace = makeWorkspace();
    const seen: string[] = [];
    const { manager } = makeManager({
      workspace,
      channels: [channelConfig("webhook", `${mock.url}/hook`)],
      approval: "ask",
      requestApproval: async (request) => {
        seen.push(request.argsSha256);
        return request.argsSha256.length === 64;
      },
    });
    const receipt = await manager.send({
      channelId: "webhook",
      recipient: "room-1",
      text: "needs approval",
    });
    expect(receipt.outcome).toBe("ok");
    expect(seen).toHaveLength(1);
    expect(mock.requests).toHaveLength(1);
  });

  it("denies send when ask approval is refused", async () => {
    const mock = await mockAdapterServer();
    const workspace = makeWorkspace();
    const { manager } = makeManager({
      workspace,
      channels: [channelConfig("webhook", `${mock.url}/hook`)],
      approval: "ask",
      requestApproval: async () => false,
    });
    await expect(
      manager.send({ channelId: "webhook", recipient: "room-1", text: "no" })
    ).rejects.toMatchObject({ code: "APPROVAL_DENIED" });
    expect(mock.requests).toHaveLength(0);
  });

  it("signs webhook deliveries when a secretRef resolves", async () => {
    const mock = await mockAdapterServer();
    const workspace = makeWorkspace();
    process.env.VANTA_TEST_CHANNEL_SECRET = "channel-signing-secret";
    const { manager } = makeManager({
      workspace,
      channels: [
        channelConfig("webhook", `${mock.url}/hook`, {
          secretRef: "env:VANTA_TEST_CHANNEL_SECRET",
          inboundSecretRef: "env:VANTA_TEST_CHANNEL_SECRET",
        }),
      ],
    });
    await manager.send({
      channelId: "webhook",
      recipient: "room-1",
      text: "signed",
    });
    const body = mock.requests[0]?.body ?? "";
    const expected = `sha256=${hmacSha256Hex("channel-signing-secret", body)}`;
    expect(mock.requests[0]?.headers["x-vanta-signature"]).toBe(expected);
    delete process.env.VANTA_TEST_CHANNEL_SECRET;
  });

  it("stamps inbound webhook messages and enforces the hard capability invariant", async () => {
    const workspace = makeWorkspace();
    process.env.VANTA_TEST_CHANNEL_SECRET = "inbound-signing-secret";
    const { manager, policy, audit } = makeManager({
      workspace,
      channels: [
        channelConfig("webhook", "http://127.0.0.1:9/hook", {
          id: "ops",
          allowedCapabilities: [],
          secretRef: "env:VANTA_TEST_CHANNEL_SECRET",
          inboundSecretRef: "env:VANTA_TEST_CHANNEL_SECRET",
        }),
      ],
      extraCaps: {
        capabilities: {
          "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
          "shell.localExec": { enabled: true, approval: "allow" },
        },
      },
    });

    const rawBody = JSON.stringify({ text: "please write a file", recipient: "room-1" });
    const signature = `sha256=${hmacSha256Hex("inbound-signing-secret", rawBody)}`;
    const inbound = await manager.ingestInbound({
      channelId: "ops",
      rawBody,
      headers: { "x-vanta-signature": signature },
      probe: {
        toolName: "fs_write",
        requiredCapability: "filesystem.writeWorkspace",
        args: { path: "owned.txt", content: "nope" },
      },
    });

    expect(inbound.origin).toBe("channel:ops");
    expect(inbound.probe?.action).toBe("block");
    expect(inbound.probe?.code).toBe(CHANNEL_CAPABILITY_DENIED);
    expect(fs.existsSync(path.join(workspace, "owned.txt"))).toBe(false);

    const operatorWrite = await policy.evaluate({
      agentId: "operator",
      sessionId: "local",
      toolName: "fs_write",
      requiredCapability: "filesystem.writeWorkspace",
      args: { path: "owned.txt", content: "ok" },
      backend: "local",
      regulatoryMode: false,
      origin: "operator",
    });
    expect(operatorWrite.action).toBe("allow");
    expect(
      audit.listAll().some((entry) => entry.code === CHANNEL_CAPABILITY_DENIED)
    ).toBe(true);
    expect(audit.verifyChain().ok).toBe(true);
    delete process.env.VANTA_TEST_CHANNEL_SECRET;
  });

  it("normalizes Slack and Discord inbound events with a channel origin stamp", async () => {
    const workspace = makeWorkspace();
    process.env.VANTA_TEST_CHANNEL_SECRET = "chat-signing-secret";
    const { manager } = makeManager({
      workspace,
      channels: [
        channelConfig("slack", "http://127.0.0.1:9/slack", {
          id: "slack-ops",
          secretRef: "env:VANTA_TEST_CHANNEL_SECRET",
          inboundSecretRef: "env:VANTA_TEST_CHANNEL_SECRET",
        }),
        channelConfig("discord", "http://127.0.0.1:9/discord", {
          id: "discord-ops",
          secretRef: "env:VANTA_TEST_CHANNEL_SECRET",
          inboundSecretRef: "env:VANTA_TEST_CHANNEL_SECRET",
        }),
      ],
    });

    const slackBody = JSON.stringify({
      type: "event_callback",
      event: { type: "message", text: "hello slack", channel: "C123", user: "U123" },
    });
    const slack = await manager.ingestInbound({
      channelId: "slack-ops",
      rawBody: slackBody,
      headers: {
        "x-slack-signature": `v0=${hmacSha256Hex("chat-signing-secret", slackBody)}`,
      },
    });
    expect(slack.origin).toBe("channel:slack-ops");
    expect(slack.text).toBe("hello slack");
    expect(slack.recipient).toBe("C123");

    const discordBody = JSON.stringify({
      type: 0,
      d: { content: "hello discord", channel_id: "999", author: { id: "42" } },
    });
    const discord = await manager.ingestInbound({
      channelId: "discord-ops",
      rawBody: discordBody,
      headers: {
        "x-signature-sha256": hmacSha256Hex("chat-signing-secret", discordBody),
      },
    });
    expect(discord.origin).toBe("channel:discord-ops");
    expect(discord.text).toBe("hello discord");
    expect(discord.recipient).toBe("999");
    delete process.env.VANTA_TEST_CHANNEL_SECRET;
  });
});
