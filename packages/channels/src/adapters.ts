import {
  stampInboundChannelMessage,
  type ChannelInboundMessage,
} from "@vanta-prime/plugins";
import { ChannelError } from "./errors.js";
import type { ChannelAdapterKind, ChannelConfig, ChannelFetch } from "./types.js";
import { signOutboundBody } from "./hmac.js";

export interface AdapterSendInput {
  config: ChannelConfig;
  recipient: string;
  text: string;
  secret?: string;
  fetch: ChannelFetch;
}

export interface AdapterSendResult {
  httpStatus: number;
}

export interface NormalizedInbound {
  text: string;
  recipient?: string;
  challenge?: string;
  ping?: boolean;
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json; charset=utf-8",
    ...extra,
  };
}

async function postJson(
  fetchImpl: ChannelFetch,
  url: string,
  body: unknown,
  headers: Record<string, string>
): Promise<AdapterSendResult> {
  const payload = JSON.stringify(body);
  const response = await fetchImpl(url, {
    method: "POST",
    headers,
    body: payload,
  });
  if (!response.ok) {
    throw new ChannelError(
      "CHANNEL_SEND_FAIL",
      `Outbound channel POST failed with HTTP ${response.status}.`
    );
  }
  return { httpStatus: response.status };
}

export async function sendWebhook(input: AdapterSendInput): Promise<AdapterSendResult> {
  const body = {
    channelId: input.config.id,
    recipient: input.recipient,
    text: input.text,
  };
  const payload = JSON.stringify(body);
  const headers = jsonHeaders();
  if (input.secret) {
    headers["x-vanta-signature"] = signOutboundBody(input.secret, payload);
  }
  const response = await input.fetch(input.config.outboundUrl, {
    method: "POST",
    headers,
    body: payload,
  });
  if (!response.ok) {
    throw new ChannelError(
      "CHANNEL_SEND_FAIL",
      `Outbound channel POST failed with HTTP ${response.status}.`
    );
  }
  return { httpStatus: response.status };
}

export async function sendSlack(input: AdapterSendInput): Promise<AdapterSendResult> {
  const headers = jsonHeaders();
  if (input.secret) {
    headers.authorization = `Bearer ${input.secret}`;
  }
  const webhookStyle = /\/services\//.test(input.config.outboundUrl);
  const body = webhookStyle
    ? { text: input.text, channel: input.recipient }
    : { channel: input.recipient, text: input.text };
  return postJson(input.fetch, input.config.outboundUrl, body, headers);
}

export async function sendDiscord(input: AdapterSendInput): Promise<AdapterSendResult> {
  const headers = jsonHeaders();
  if (input.secret) {
    headers.authorization = `Bot ${input.secret}`;
  }
  const webhookStyle = /\/webhooks\//.test(input.config.outboundUrl);
  const url = webhookStyle
    ? input.config.outboundUrl
    : `${input.config.outboundUrl.replace(/\/+$/, "")}/channels/${encodeURIComponent(input.recipient)}/messages`;
  const body = webhookStyle
    ? { content: input.text }
    : { content: input.text };
  return postJson(input.fetch, url, body, headers);
}

export async function sendWithAdapter(
  kind: ChannelAdapterKind,
  input: AdapterSendInput
): Promise<AdapterSendResult> {
  switch (kind) {
    case "webhook":
      return sendWebhook(input);
    case "slack":
      return sendSlack(input);
    case "discord":
      return sendDiscord(input);
    default: {
      const exhaustive: never = kind;
      throw new ChannelError("CHANNEL_ADAPTER_UNKNOWN", `Unknown adapter '${exhaustive}'.`);
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function normalizeInboundPayload(
  adapter: ChannelAdapterKind,
  rawBody: string
): NormalizedInbound {
  let parsed: unknown = {};
  if (rawBody.trim()) {
    try {
      parsed = JSON.parse(rawBody) as unknown;
    } catch {
      if (adapter === "webhook") {
        return { text: rawBody };
      }
      throw new ChannelError("CHANNEL_INBOUND_INVALID", "Inbound body must be JSON.");
    }
  }
  const row = asRecord(parsed) ?? {};

  switch (adapter) {
    case "webhook": {
      const text =
        typeof row.text === "string"
          ? row.text
          : typeof row.message === "string"
            ? row.message
            : rawBody;
      return {
        text,
        recipient: typeof row.recipient === "string" ? row.recipient : undefined,
      };
    }
    case "slack": {
      if (row.type === "url_verification" && typeof row.challenge === "string") {
        return { text: "", challenge: row.challenge };
      }
      const event = asRecord(row.event) ?? row;
      const text = typeof event.text === "string" ? event.text : "";
      const recipient =
        typeof event.channel === "string"
          ? event.channel
          : typeof event.user === "string"
            ? event.user
            : undefined;
      return { text, recipient };
    }
    case "discord": {
      if (row.type === 1) {
        return { text: "", ping: true };
      }
      const data = asRecord(row.d) ?? row;
      const text =
        typeof data.content === "string"
          ? data.content
          : typeof data.text === "string"
            ? data.text
            : "";
      const recipient =
        typeof data.channel_id === "string"
          ? data.channel_id
          : typeof data.author === "object" &&
              data.author &&
              typeof (data.author as { id?: unknown }).id === "string"
            ? ((data.author as { id: string }).id)
            : undefined;
      return { text, recipient };
    }
    default: {
      const exhaustive: never = adapter;
      throw new ChannelError("CHANNEL_ADAPTER_UNKNOWN", `Unknown adapter '${exhaustive}'.`);
    }
  }
}

export function stampNormalizedInbound(
  channelId: string,
  message: ChannelInboundMessage
): ChannelInboundMessage & { origin: `channel:${string}` } {
  return stampInboundChannelMessage(channelId, message);
}
