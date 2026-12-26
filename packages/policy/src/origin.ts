export type CallerOrigin =
  | "agent"
  | "operator"
  | "acp"
  | "cron"
  | "verifier"
  | `defender:${string}`
  | `channel:${string}`;

export const ACP_WS_PROTOCOL = "vanta.acp";
export const ACP_CALLER_HEADER = "x-vanta-caller";

const DEFENDER_ORIGIN = /^defender:[A-Za-z0-9._-]+$/;
const CHANNEL_ORIGIN = /^channel:[a-z0-9][a-z0-9._-]{0,127}$/;

export function isChannelOrigin(value: unknown): value is `channel:${string}` {
  return typeof value === "string" && CHANNEL_ORIGIN.test(value);
}

export function channelIdFromOrigin(origin: `channel:${string}`): string {
  return origin.slice("channel:".length);
}

export function isCallerOrigin(value: unknown): value is CallerOrigin {
  if (typeof value !== "string" || value.length === 0) return false;
  switch (value) {
    case "agent":
    case "operator":
    case "acp":
    case "cron":
    case "verifier":
      return true;
    default:
      return DEFENDER_ORIGIN.test(value) || CHANNEL_ORIGIN.test(value);
  }
}

function headerValues(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  const raw = Array.isArray(value) ? value : [value];
  return raw.flatMap((entry) =>
    entry
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
  );
}

/**
 * Map a WebSocket handshake to a connection origin. Only a recognized ACP
 * subprotocol or caller header may stamp `acp`. Cron, verifier, and defender
 * origins are never granted from client handshake fields.
 */
export function stampConnectionOrigin(input: {
  /** Server-validated ticket binding, never a client header. */
  boundAgentId?: string;
  protocol?: string | string[];
  callerHeader?: string | string[];
}): Extract<CallerOrigin, "operator" | "acp" | "agent"> {
  if (input.boundAgentId) return "agent";
  const protocols = headerValues(input.protocol).map((value) =>
    value.toLowerCase()
  );
  const callers = headerValues(input.callerHeader).map((value) =>
    value.toLowerCase()
  );
  if (protocols.includes(ACP_WS_PROTOCOL) || callers.includes("acp")) {
    return "acp";
  }
  return "operator";
}
