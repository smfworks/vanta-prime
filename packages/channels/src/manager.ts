import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertDeclaredOutboundHost,
  resolveSecretRef,
  type AuditLog,
  type CapabilityKey,
  type PolicyEngine,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { channelOrigin } from "@vanta-prime/plugins";
import { normalizeInboundPayload, sendWithAdapter, stampNormalizedInbound } from "./adapters.js";
import {
  defaultChannelsPath,
  loadChannelConfigs,
  parseChannelConfig,
  toPublicView,
} from "./config.js";
import { ChannelError } from "./errors.js";
import { hashChannelSendArgs, sha256Hex } from "./hash.js";
import { verifyInboundSignature } from "./hmac.js";
import {
  CHANNEL_INBOUND_DENIED,
  CHANNEL_INBOUND_OK,
  CHANNEL_RECIPIENT_DENIED,
  CHANNEL_SEND_DENIED,
  CHANNEL_SEND_FAIL,
  CHANNEL_SEND_OK,
  type ChannelApprovalRequest,
  type ChannelConfig,
  type ChannelFetch,
  type ChannelInboundRequest,
  type ChannelInboundResult,
  type ChannelPublicView,
  type ChannelSendReceipt,
  type ChannelSendRequest,
} from "./types.js";

export interface ChannelManagerOptions {
  workspaceRoot: string;
  settings: () => VantaSecuritySettings;
  policy: PolicyEngine;
  audit: AuditLog;
  isLockdown?: () => boolean;
  requestApproval?: (request: ChannelApprovalRequest) => Promise<boolean>;
  fetch?: ChannelFetch;
  homeDir?: string;
  channelsPath?: string;
  channels?: ChannelConfig[];
}

function defaultFetch(): ChannelFetch {
  return async (input, init) => {
    const response = await fetch(input, init);
    return {
      ok: response.ok,
      status: response.status,
      text: () => response.text(),
    };
  };
}

export class ChannelManager {
  private readonly channels = new Map<string, ChannelConfig>();
  private readonly receipts: ChannelSendReceipt[] = [];
  private readonly receiptPath: string;

  constructor(private readonly options: ChannelManagerOptions) {
    this.receiptPath = path.join(options.workspaceRoot, "channels", "receipts.jsonl");
    const loaded =
      options.channels ??
      loadChannelConfigs(options.channelsPath ?? defaultChannelsPath(options.workspaceRoot));
    for (const channel of loaded) {
      this.channels.set(channel.id, parseChannelConfig(channel));
    }
    this.options.policy.setChannelCapabilityResolver((channelId) =>
      this.allowedCapabilities(channelId)
    );
    this.loadReceipts();
  }

  list(): ChannelPublicView[] {
    return [...this.channels.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((channel) => toPublicView(channel));
  }

  get(channelId: string): ChannelPublicView | undefined {
    const channel = this.channels.get(channelId);
    return channel ? toPublicView(channel) : undefined;
  }

  allowedCapabilities(channelId: string): CapabilityKey[] {
    return [...(this.channels.get(channelId)?.allowedCapabilities ?? [])];
  }

  listReceipts(channelId?: string): ChannelSendReceipt[] {
    const rows = channelId
      ? this.receipts.filter((receipt) => receipt.channelId === channelId)
      : [...this.receipts];
    return rows;
  }

  async send(
    request: ChannelSendRequest,
    extras: { approvalSatisfied?: boolean } = {}
  ): Promise<ChannelSendReceipt> {
    const channelId = request.channelId.trim();
    const recipient = request.recipient.trim();
    const text = request.text ?? "";
    const messageSha256 = sha256Hex(text);
    const sessionId = request.sessionId ?? "gateway";
    const agentId = request.agentId ?? "operator";

    const deny = (
      code: string,
      reason: string,
      auditCode = CHANNEL_SEND_DENIED
    ): never => {
      const receipt = this.recordReceipt({
        channelId,
        adapter: this.channels.get(channelId)?.adapter ?? "webhook",
        recipient,
        messageSha256,
        citationCount: request.citationCount,
        artifactSha256s: request.artifactSha256s,
        outcome: "denied",
        code,
        reason,
      });
      this.options.audit.append({
        sessionId,
        agentId,
        toolName: "channels.send",
        hookId: "channels",
        outcome: "block",
        code: auditCode,
        reason: JSON.stringify({
          channelId,
          recipient,
          messageSha256,
          citationCount: request.citationCount ?? 0,
          artifactSha256s: request.artifactSha256s ?? [],
          detail: reason,
        }),
      });
      throw new ChannelError(code, reason);
    };

    if (this.options.isLockdown?.()) {
      deny("INTEGRITY_LOCKDOWN", "INTEGRITY_LOCKDOWN: channels.send is blocked.");
    }

    const channel = this.channels.get(channelId);
    if (!channel || !channel.enabled) {
      deny("CHANNEL_UNKNOWN", `Unknown or disabled channel '${channelId}'.`);
    }

    if (!recipient || !channel!.recipientAllowlist.includes(recipient)) {
      deny(
        CHANNEL_RECIPIENT_DENIED,
        `Recipient '${recipient}' is not on the channel allowlist.`,
        CHANNEL_RECIPIENT_DENIED
      );
    }

    const args = {
      channelId,
      recipient,
      messageSha256,
      citationCount: request.citationCount ?? 0,
      artifactSha256s: request.artifactSha256s ?? [],
    };
    const argsSha256 = hashChannelSendArgs(args);

    const verdict = await this.options.policy.evaluate(
      {
        agentId,
        sessionId,
        toolName: "channels.send",
        requiredCapability: "channels.externalSend",
        args,
        backend: "local",
        regulatoryMode: this.options.settings().regulatory.enabled,
        origin: "operator",
      },
      { approvalSatisfied: extras.approvalSatisfied === true }
    );

    if (verdict.action === "block") {
      deny(
        verdict.blockedBy?.code ?? CHANNEL_SEND_DENIED,
        verdict.blockedBy?.reason ?? "channels.externalSend is denied."
      );
    }

    if (verdict.action === "require_approval") {
      if (!this.options.requestApproval) {
        deny("APPROVAL_REQUIRED", "channels.externalSend requires operator approval.");
      }
      const approved = await this.options.requestApproval!({
        toolName: "channels.send",
        args,
        summary: verdict.approval?.summary ?? "Approve external channel send",
        riskLevel: "high",
        argsSha256,
      });
      if (!approved) {
        deny("APPROVAL_DENIED", "External channel send was not approved.");
      }
    }

    try {
      assertDeclaredOutboundHost(
        channel!.outboundUrl,
        channel!.declaredHosts,
        channel!.id
      );
    } catch (err: unknown) {
      deny(
        "UNDECLARED_OUTBOUND_HOST",
        err instanceof Error ? err.message : "Undeclared outbound host."
      );
    }

    const secret = this.resolveSecret(channel!.secretRef);
    try {
      const posted = await sendWithAdapter(channel!.adapter, {
        config: channel!,
        recipient,
        text,
        secret,
        fetch: this.options.fetch ?? defaultFetch(),
      });
      const receipt = this.recordReceipt({
        channelId,
        adapter: channel!.adapter,
        recipient,
        messageSha256,
        citationCount: request.citationCount,
        artifactSha256s: request.artifactSha256s,
        outcome: "ok",
        code: CHANNEL_SEND_OK,
        httpStatus: posted.httpStatus,
      });
      this.options.audit.append({
        sessionId,
        agentId,
        toolName: "channels.send",
        hookId: "channels",
        outcome: "allow",
        code: CHANNEL_SEND_OK,
        reason: JSON.stringify({
          channelId,
          recipient,
          messageSha256,
          citationCount: request.citationCount ?? 0,
          artifactSha256s: request.artifactSha256s ?? [],
        }),
      });
      return receipt;
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : "Channel send failed.";
      this.recordReceipt({
        channelId,
        adapter: channel!.adapter,
        recipient,
        messageSha256,
        citationCount: request.citationCount,
        artifactSha256s: request.artifactSha256s,
        outcome: "fail",
        code: CHANNEL_SEND_FAIL,
        reason,
      });
      this.options.audit.append({
        sessionId,
        agentId,
        toolName: "channels.send",
        hookId: "channels",
        outcome: "block",
        code: CHANNEL_SEND_FAIL,
        reason: JSON.stringify({
          channelId,
          recipient,
          messageSha256,
          detail: reason,
        }),
      });
      throw err instanceof ChannelError
        ? err
        : new ChannelError(CHANNEL_SEND_FAIL, reason);
    }
  }

  async ingestInbound(request: ChannelInboundRequest): Promise<ChannelInboundResult> {
    const channelId = request.channelId.trim();
    const channel = this.channels.get(channelId);
    const deny = (code: string, reason: string): never => {
      this.options.audit.append({
        sessionId: "gateway",
        agentId: `channel:${channelId || "unknown"}`,
        toolName: "channels.ingestInbound",
        hookId: "channels",
        outcome: "block",
        code: CHANNEL_INBOUND_DENIED,
        reason: JSON.stringify({ channelId, detail: reason, code }),
      });
      throw new ChannelError(code, reason);
    };

    if (this.options.isLockdown?.()) {
      deny("INTEGRITY_LOCKDOWN", "INTEGRITY_LOCKDOWN: inbound channel messages are blocked.");
    }
    if (!channel || !channel.enabled) {
      deny("CHANNEL_UNKNOWN", `Unknown or disabled channel '${channelId}'.`);
    }

    if (!request.skipSignature) {
      const secret = this.resolveSecret(channel!.inboundSecretRef);
      if (!secret) {
        deny(
          "CHANNEL_SIGNATURE_REQUIRED",
          "Inbound channel messages require a configured signing secret."
        );
      }
      const ok = verifyInboundSignature({
        secret: secret!,
        rawBody: request.rawBody,
        headers: request.headers,
        adapter: channel!.adapter,
      });
      if (!ok) {
        deny("CHANNEL_SIGNATURE_INVALID", "Inbound channel signature verification failed.");
      }
    }

    const normalized = normalizeInboundPayload(channel!.adapter, request.rawBody);
    const stamped = stampNormalizedInbound(channelId, {
      channelId,
      text: normalized.text,
      recipient: normalized.recipient,
    });
    const origin = channelOrigin(channelId);

    this.options.audit.append({
      sessionId: "gateway",
      agentId: origin,
      toolName: "channels.ingestInbound",
      hookId: "channels",
      outcome: "allow",
      code: CHANNEL_INBOUND_OK,
      reason: JSON.stringify({
        channelId,
        origin,
        messageSha256: sha256Hex(normalized.text),
      }),
    });

    const result: ChannelInboundResult = {
      ok: true,
      channelId,
      origin: stamped.origin,
      text: stamped.text,
      recipient: stamped.recipient,
      challenge: normalized.challenge,
      ping: normalized.ping,
    };

    if (request.probe?.requiredCapability) {
      const verdict = await this.options.policy.evaluate({
        agentId: origin,
        sessionId: `channel:${channelId}`,
        toolName: request.probe.toolName,
        requiredCapability: request.probe.requiredCapability,
        args: request.probe.args ?? {},
        backend: "local",
        regulatoryMode: this.options.settings().regulatory.enabled,
        origin,
      });
      result.probe = {
        action: verdict.action,
        code: verdict.blockedBy?.code,
        reason: verdict.blockedBy?.reason,
      };
    }

    return result;
  }

  private resolveSecret(ref: string): string | undefined {
    const resolved = resolveSecretRef(ref, { homeDir: this.options.homeDir });
    if (!resolved.ok) {
      throw new ChannelError(resolved.code, resolved.reason);
    }
    return resolved.value;
  }

  private recordReceipt(
    input: Omit<ChannelSendReceipt, "id" | "createdAt">
  ): ChannelSendReceipt {
    const receipt: ChannelSendReceipt = {
      ...input,
      id: `chrcpt_${crypto.randomBytes(8).toString("hex")}`,
      createdAt: new Date().toISOString(),
    };
    this.receipts.push(receipt);
    fs.mkdirSync(path.dirname(this.receiptPath), { recursive: true });
    fs.appendFileSync(this.receiptPath, `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
    return receipt;
  }

  private loadReceipts(): void {
    try {
      const raw = fs.readFileSync(this.receiptPath, "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        this.receipts.push(JSON.parse(line) as ChannelSendReceipt);
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw err;
    }
  }
}
