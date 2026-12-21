import type { CapabilityKey } from "@vanta-prime/policy";

export const CHANNEL_ADAPTER_KINDS = ["webhook", "slack", "discord"] as const;
export type ChannelAdapterKind = (typeof CHANNEL_ADAPTER_KINDS)[number];

export const CHANNEL_SEND_OK = "CHANNEL_SEND_OK";
export const CHANNEL_SEND_DENIED = "CHANNEL_SEND_DENIED";
export const CHANNEL_SEND_FAIL = "CHANNEL_SEND_FAIL";
export const CHANNEL_RECIPIENT_DENIED = "CHANNEL_RECIPIENT_DENIED";
export const CHANNEL_CAPABILITY_DENIED = "CHANNEL_CAPABILITY_DENIED";
export const CHANNEL_INBOUND_OK = "CHANNEL_INBOUND_OK";
export const CHANNEL_INBOUND_DENIED = "CHANNEL_INBOUND_DENIED";

export interface ChannelConfig {
  id: string;
  adapter: ChannelAdapterKind;
  enabled: boolean;
  recipientAllowlist: string[];
  allowedCapabilities: CapabilityKey[];
  outboundUrl: string;
  declaredHosts: string[];
  secretRef: string;
  inboundSecretRef: string;
}

export interface ChannelPublicView {
  id: string;
  adapter: ChannelAdapterKind;
  enabled: boolean;
  origin: `channel:${string}`;
  recipientAllowlist: string[];
  allowedCapabilities: CapabilityKey[];
  declaredHosts: string[];
  outboundHost: string;
  secretRef: string;
  inboundSecretRef: string;
}

export interface ChannelSendRequest {
  channelId: string;
  recipient: string;
  text: string;
  sessionId?: string;
  agentId?: string;
  citationCount?: number;
  artifactSha256s?: string[];
}

export interface ChannelSendReceipt {
  id: string;
  channelId: string;
  adapter: ChannelAdapterKind;
  recipient: string;
  messageSha256: string;
  citationCount?: number;
  artifactSha256s?: string[];
  outcome: "ok" | "denied" | "fail";
  code: string;
  reason?: string;
  createdAt: string;
  httpStatus?: number;
}

export interface ChannelInboundRequest {
  channelId: string;
  rawBody: string;
  headers?: Record<string, string | string[] | undefined>;
  /** Authenticated operator RPC may skip HMAC; HTTP inbound never skips. */
  skipSignature?: boolean;
  probe?: {
    toolName: string;
    requiredCapability?: CapabilityKey;
    args?: Record<string, unknown>;
  };
}

export interface ChannelInboundResult {
  ok: true;
  channelId: string;
  origin: `channel:${string}`;
  text: string;
  recipient?: string;
  challenge?: string;
  ping?: boolean;
  probe?: {
    action: "allow" | "block" | "require_approval";
    code?: string;
    reason?: string;
  };
}

export interface ChannelApprovalRequest {
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  riskLevel: "medium" | "high";
  argsSha256: string;
}

export type ChannelFetch = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }
) => Promise<{
  ok: boolean;
  status: number;
  text?: () => Promise<string>;
}>;
