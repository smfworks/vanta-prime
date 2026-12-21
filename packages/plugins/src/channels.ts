import { PluginError } from "./errors.js";
import { assertPluginPermission } from "./permissions.js";
import type { PluginRecord } from "./registry.js";
import type { PluginChannelDescriptor } from "./extensionTypes.js";

export const CHANNEL_ORIGIN_PREFIX = "channel:";

export interface ChannelInboundMessage {
  channelId: string;
  text: string;
  recipient?: string;
  origin?: string;
  metadata?: Record<string, unknown>;
}

export interface ChannelOutboundMessage {
  channelId: string;
  recipient: string;
  text: string;
}

export interface ChannelAdapterContract {
  readonly id: string;
  readonly pluginId: string;
  stampInbound(message: ChannelInboundMessage): ChannelInboundMessage & { origin: `channel:${string}` };
  assertOutbound(
    record: PluginRecord,
    message: ChannelOutboundMessage
  ): void;
}

const CHANNEL_ID_REGEX = /^[a-z0-9][a-z0-9._-]{0,127}$/;

export function channelOrigin(channelId: string): `channel:${string}` {
  const id = channelId.trim();
  if (!CHANNEL_ID_REGEX.test(id)) {
    throw new PluginError(
      "PLUGIN_CHANNEL_ORIGIN_INVALID",
      `Channel id '${channelId}' is not a valid origin stamp.`
    );
  }
  return `${CHANNEL_ORIGIN_PREFIX}${id}`;
}

export function isChannelOrigin(value: unknown): value is `channel:${string}` {
  return typeof value === "string" && /^channel:[a-z0-9][a-z0-9._-]{0,127}$/.test(value);
}

export function stampInboundChannelMessage(
  channelId: string,
  message: ChannelInboundMessage
): ChannelInboundMessage & { origin: `channel:${string}` } {
  const origin = channelOrigin(channelId);
  if (message.origin && message.origin !== origin) {
    throw new PluginError(
      "PLUGIN_CHANNEL_ORIGIN_INVALID",
      "Inbound channel messages cannot override origin; they are stamped channel:<id>."
    );
  }
  if (message.origin === "user" || message.origin === "system") {
    throw new PluginError(
      "PLUGIN_CHANNEL_ORIGIN_INVALID",
      "Inbound channel messages cannot use user or system origin."
    );
  }
  return {
    ...message,
    channelId,
    origin,
  };
}

export function assertChannelOutboundSend(
  record: PluginRecord,
  channel: PluginChannelDescriptor,
  message: ChannelOutboundMessage
): void {
  assertPluginPermission(
    {
      id: record.id,
      requested: record.requestedPermissions,
      granted: record.grantedPermissions,
    },
    { kind: "capability", capability: "channels.externalSend" }
  );
  const recipient = message.recipient.trim();
  if (!recipient) {
    throw new PluginError(
      "PLUGIN_CHANNEL_SEND_DENIED",
      "Outbound channel sends require a recipient."
    );
  }
  if (
    channel.recipientAllowlist.length > 0 &&
    !channel.recipientAllowlist.includes(recipient)
  ) {
    throw new PluginError(
      "PLUGIN_CHANNEL_SEND_DENIED",
      `Recipient '${recipient}' is not on the channel allowlist.`
    );
  }
}

export function createChannelAdapterContract(
  descriptor: PluginChannelDescriptor
): ChannelAdapterContract {
  return {
    id: descriptor.id,
    pluginId: descriptor.pluginId,
    stampInbound(message) {
      return stampInboundChannelMessage(descriptor.id, message);
    },
    assertOutbound(record, message) {
      assertChannelOutboundSend(record, descriptor, message);
    },
  };
}

export class PluginChannelRegistry {
  private readonly channels = new Map<string, PluginChannelDescriptor>();

  list(): PluginChannelDescriptor[] {
    return [...this.channels.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): PluginChannelDescriptor | undefined {
    return this.channels.get(id);
  }

  listForPlugin(pluginId: string): PluginChannelDescriptor[] {
    return this.list().filter((channel) => channel.pluginId === pluginId);
  }

  register(record: PluginRecord, channel: PluginChannelDescriptor): ChannelAdapterContract {
    this.channels.set(`${record.id}:${channel.id}`, {
      ...channel,
      pluginId: record.id,
    });
    return createChannelAdapterContract({ ...channel, pluginId: record.id });
  }

  unregisterPlugin(pluginId: string): void {
    for (const [key, channel] of this.channels) {
      if (channel.pluginId === pluginId) this.channels.delete(key);
    }
  }
}
