import crypto from "node:crypto";

const SAFE_KEYS_BY_METHOD: Record<string, readonly string[]> = {
  "agent.prompt": ["sessionId", "agentId", "topic", "intent"],
  "chat.send": ["sessionId", "agentId"],
  "channels.ingestInbound": ["channelId", "skipSignature"],
  "agents.send": ["agentId", "toAgentId", "parentMessageId"],
  "agents.messages.ack": ["id", "agentId"],
  "skills.import": ["dryRun", "overwrite", "strict"],
  "index.verify": ["requireSigned"],
  "cron.create": ["name", "cronExpr", "regulatoryMode"],
  "cron.trigger": ["id", "jobId"],
};

const SENSITIVE_KEYS = new Set([
  "prompt",
  "text",
  "rawBody",
  "body",
  "payload",
  "message",
  "content",
  "userPrompt",
  "images",
  "userParts",
]);

function digest(value: unknown): { bytes: number; sha256: string } {
  const encoded =
    typeof value === "string" ? value : JSON.stringify(value ?? null);
  return {
    bytes: Buffer.byteLength(encoded, "utf8"),
    sha256: crypto.createHash("sha256").update(encoded).digest("hex"),
  };
}

/**
 * Persist only allowlisted RPC metadata. Sensitive fields are recorded as
 * byte length plus SHA-256, never as raw prompt or message text.
 */
export function allowlistRpcAttributes(
  method: string,
  params: Record<string, unknown>
): Record<string, unknown> {
  const allowed = new Set(SAFE_KEYS_BY_METHOD[method] ?? ["sessionId", "agentId", "id"]);
  const out: Record<string, unknown> = { method };
  for (const [key, value] of Object.entries(params)) {
    if (SENSITIVE_KEYS.has(key)) {
      const hashed = digest(value);
      out[`${key}Bytes`] = hashed.bytes;
      out[`${key}Sha256`] = hashed.sha256;
      continue;
    }
    if (allowed.has(key)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        out[key] = value;
      }
    }
  }
  return out;
}
