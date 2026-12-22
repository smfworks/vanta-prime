import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { AuditLog } from "@vanta-prime/policy";
import {
  AGENT_DISABLED,
  AGENT_HOP_LIMIT_EXCEEDED,
  AGENT_MESSAGE_DELIVERED,
  AGENT_MESSAGE_DENIED,
  AGENT_MESSAGE_INVALID,
  AGENT_MESSAGE_LOOP_DENIED,
  AGENT_MESSAGE_NOT_FOUND,
  AGENT_MESSAGE_SENT,
  AGENT_MESSAGING_DENIED,
  AGENT_NOT_FOUND,
  AGENT_ORIGIN_SPOOF_DENIED,
  AgentError,
} from "./errors.js";
import {
  AGENT_ID_REGEX,
  DEFAULT_MAX_HOP_DEPTH,
  type AgentProfile,
} from "./schema.js";
import type { AgentProfileStore } from "./store.js";

export type AgentMessageStatus = "queued" | "delivered" | "denied" | "failed";

export type AgentMessagePayload = string | Record<string, unknown> | unknown[];

export interface AgentMessage {
  id: string;
  fromAgentId: string;
  toAgentId: string;
  origin: string;
  correlationId: string;
  hopDepth: number;
  payload: AgentMessagePayload;
  payloadSha256: string;
  status: AgentMessageStatus;
  createdAt: string;
  deliveredAt: string | null;
  parentMessageId: string | null;
  hopPath: string[];
}

export interface AgentMessageSendInput {
  toAgentId: string;
  payload: unknown;
  correlationId?: string;
  parentMessageId?: string;
  origin?: string;
}

export interface AgentMessageListFilter {
  agentId?: string;
  status?: AgentMessageStatus;
  correlationId?: string;
}

export interface AgentMessageStoreOptions {
  workspaceRoot: string;
  dbPath?: string;
  audit?: AuditLog;
}

export interface AgentMessageBusOptions {
  profiles: AgentProfileStore;
  messages: AgentMessageStore;
  audit?: AuditLog;
}

interface MessageRow {
  id: string;
  from_agent_id: string;
  to_agent_id: string;
  origin: string;
  correlation_id: string;
  hop_depth: number;
  payload_json: string;
  payload_sha256: string;
  status: AgentMessageStatus;
  created_at: string;
  delivered_at: string | null;
  parent_message_id: string | null;
  hop_path_json: string;
}

const AGENT_ORIGIN_REGEX = /^agent:([a-z0-9][a-z0-9_-]{0,63})$/;
const MESSAGE_STATUSES: readonly AgentMessageStatus[] = [
  "queued",
  "delivered",
  "denied",
  "failed",
];

function nowIso(): string {
  return new Date().toISOString();
}

export function stampAgentOrigin(fromAgentId: string): string {
  if (!AGENT_ID_REGEX.test(fromAgentId)) {
    throw new AgentError(
      AGENT_MESSAGE_INVALID,
      `Agent id '${fromAgentId}' is invalid.`
    );
  }
  return `agent:${fromAgentId}`;
}

export function isAgentOrigin(value: unknown): value is `agent:${string}` {
  return typeof value === "string" && AGENT_ORIGIN_REGEX.test(value);
}

export function agentIdFromOrigin(origin: string): string | undefined {
  const match = AGENT_ORIGIN_REGEX.exec(origin);
  return match?.[1];
}

function canonicalPayload(payload: unknown): {
  payload: AgentMessagePayload;
  canonical: string;
} {
  if (typeof payload === "string") {
    if (payload.length === 0 || payload.length > 32_000) {
      throw new AgentError(
        AGENT_MESSAGE_INVALID,
        "Message payload text must be between 1 and 32000 characters."
      );
    }
    return { payload, canonical: payload };
  }
  if (payload && typeof payload === "object") {
    const canonical = JSON.stringify(payload);
    if (!canonical || canonical.length > 32_000) {
      throw new AgentError(
        AGENT_MESSAGE_INVALID,
        "Structured message payload is empty or too large."
      );
    }
    return { payload: payload as AgentMessagePayload, canonical };
  }
  throw new AgentError(
    AGENT_MESSAGE_INVALID,
    "Message payload must be text or structured JSON."
  );
}

export function hashAgentMessagePayload(payload: unknown): string {
  const { canonical } = canonicalPayload(payload);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function auditReason(message: {
  fromAgentId: string;
  toAgentId: string;
  origin: string;
  id: string;
  payloadSha256: string;
  hopDepth: number;
}): string {
  return [
    `fromAgentId=${message.fromAgentId}`,
    `toAgentId=${message.toAgentId}`,
    `origin=${message.origin}`,
    `messageId=${message.id}`,
    `payloadSha256=${message.payloadSha256}`,
    `hopDepth=${message.hopDepth}`,
  ].join(" ");
}

export class AgentMessageStore {
  readonly workspaceRoot: string;
  readonly dbPath: string;
  private readonly db: Database.Database;
  private readonly audit?: AuditLog;

  constructor(options: AgentMessageStoreOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.dbPath = options.dbPath
      ? path.resolve(options.dbPath)
      : path.join(this.workspaceRoot, "agents.db");
    this.audit = options.audit;
    fs.mkdirSync(this.workspaceRoot, { recursive: true });
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_messages (
        id TEXT PRIMARY KEY,
        from_agent_id TEXT NOT NULL,
        to_agent_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        hop_depth INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        delivered_at TEXT,
        parent_message_id TEXT,
        hop_path_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_messages_to
        ON agent_messages (to_agent_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_messages_from
        ON agent_messages (from_agent_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_messages_correlation
        ON agent_messages (correlation_id, hop_depth);
    `);
  }

  private mapRow(row: MessageRow): AgentMessage {
    return {
      id: row.id,
      fromAgentId: row.from_agent_id,
      toAgentId: row.to_agent_id,
      origin: row.origin,
      correlationId: row.correlation_id,
      hopDepth: row.hop_depth,
      payload: JSON.parse(row.payload_json) as AgentMessagePayload,
      payloadSha256: row.payload_sha256,
      status: row.status,
      createdAt: row.created_at,
      deliveredAt: row.delivered_at,
      parentMessageId: row.parent_message_id,
      hopPath: JSON.parse(row.hop_path_json) as string[],
    };
  }

  insert(message: AgentMessage): AgentMessage {
    this.db
      .prepare(
        `INSERT INTO agent_messages
          (id, from_agent_id, to_agent_id, origin, correlation_id, hop_depth,
           payload_json, payload_sha256, status, created_at, delivered_at,
           parent_message_id, hop_path_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        message.id,
        message.fromAgentId,
        message.toAgentId,
        message.origin,
        message.correlationId,
        message.hopDepth,
        JSON.stringify(message.payload),
        message.payloadSha256,
        message.status,
        message.createdAt,
        message.deliveredAt,
        message.parentMessageId,
        JSON.stringify(message.hopPath)
      );
    return message;
  }

  get(id: string): AgentMessage | undefined {
    const row = this.db
      .prepare("SELECT * FROM agent_messages WHERE id = ?")
      .get(id) as MessageRow | undefined;
    return row ? this.mapRow(row) : undefined;
  }

  require(id: string): AgentMessage {
    const message = this.get(id);
    if (!message) {
      throw new AgentError(
        AGENT_MESSAGE_NOT_FOUND,
        `Agent message '${id}' was not found.`
      );
    }
    return message;
  }

  list(filter: AgentMessageListFilter = {}): AgentMessage[] {
    const clauses: string[] = [];
    const values: unknown[] = [];
    if (filter.agentId) {
      clauses.push("(from_agent_id = ? OR to_agent_id = ?)");
      values.push(filter.agentId, filter.agentId);
    }
    if (filter.status) {
      if (!MESSAGE_STATUSES.includes(filter.status)) {
        throw new AgentError(
          AGENT_MESSAGE_INVALID,
          `Unknown message status '${filter.status}'.`
        );
      }
      clauses.push("status = ?");
      values.push(filter.status);
    }
    if (filter.correlationId) {
      clauses.push("correlation_id = ?");
      values.push(filter.correlationId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_messages ${where} ORDER BY created_at ASC, id ASC`
      )
      .all(...values) as MessageRow[];
    return rows.map((row) => this.mapRow(row));
  }

  markDelivered(id: string, deliveredAt: string): AgentMessage {
    const current = this.require(id);
    if (current.status === "delivered") return current;
    if (current.status !== "queued") {
      throw new AgentError(
        AGENT_MESSAGE_INVALID,
        `Message '${id}' cannot be acknowledged from status '${current.status}'.`
      );
    }
    this.db
      .prepare(
        "UPDATE agent_messages SET status = ?, delivered_at = ? WHERE id = ?"
      )
      .run("delivered", deliveredAt, id);
    return this.require(id);
  }

  close(): void {
    this.db.close();
  }
}

function maxHopDepthFor(profile: AgentProfile): number {
  return profile.messaging?.maxHopDepth ?? DEFAULT_MAX_HOP_DEPTH;
}

function canSendTo(sender: AgentProfile, toAgentId: string): boolean {
  return Boolean(sender.messaging?.allowSendTo?.includes(toAgentId));
}

function canReceiveFrom(recipient: AgentProfile, fromAgentId: string): boolean {
  return Boolean(recipient.messaging?.allowReceiveFrom?.includes(fromAgentId));
}

export class AgentMessageBus {
  private readonly profiles: AgentProfileStore;
  private readonly messages: AgentMessageStore;
  private readonly audit?: AuditLog;

  constructor(options: AgentMessageBusOptions) {
    this.profiles = options.profiles;
    this.messages = options.messages;
    this.audit = options.audit;
  }

  private appendAudit(
    message: {
      fromAgentId: string;
      toAgentId: string;
      origin: string;
      id: string;
      payloadSha256: string;
      hopDepth: number;
    },
    toolName: string,
    outcome: "allow" | "block",
    code: string
  ): void {
    this.audit?.append({
      sessionId: "agents",
      agentId: message.fromAgentId,
      toolName,
      hookId: "agents.messaging",
      outcome,
      code,
      reason: auditReason(message),
      evidenceSha256: message.payloadSha256,
    });
  }

  private deny(
    partial: {
      fromAgentId: string;
      toAgentId: string;
      origin: string;
      payloadSha256: string;
      hopDepth: number;
    },
    code: string,
    reason: string
  ): never {
    const deniedId = crypto.randomUUID();
    this.appendAudit(
      { ...partial, id: deniedId },
      "agents.send",
      "block",
      code
    );
    throw new AgentError(code, reason);
  }

  send(input: AgentMessageSendInput | unknown): AgentMessage {
    throw new AgentError(
      AGENT_MESSAGE_INVALID,
      "Use sendAs(authenticatedAgentId, input); caller-supplied fromAgentId is not accepted."
    );
  }

  sendAs(
    authenticatedAgentId: string,
    input: AgentMessageSendInput | unknown
  ): AgentMessage {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new AgentError(AGENT_MESSAGE_INVALID, "Send input must be an object.");
    }
    const row = input as Record<string, unknown>;
    const fromAgentId =
      typeof authenticatedAgentId === "string" ? authenticatedAgentId.trim() : "";
    if (typeof row.fromAgentId === "string" && row.fromAgentId.trim()) {
      throw new AgentError(
        AGENT_ORIGIN_SPOOF_DENIED,
        "Caller-supplied fromAgentId is not allowed. Sender identity is bound to the authenticated agent."
      );
    }
    const toAgentId = typeof row.toAgentId === "string" ? row.toAgentId.trim() : "";
    if (!AGENT_ID_REGEX.test(fromAgentId) || !AGENT_ID_REGEX.test(toAgentId)) {
      throw new AgentError(
        AGENT_MESSAGE_INVALID,
        "authenticated agent id and toAgentId must be safe agent slugs."
      );
    }

    const stampedOrigin = stampAgentOrigin(fromAgentId);
    const { payload, canonical } = canonicalPayload(row.payload);
    const payloadSha256 = crypto
      .createHash("sha256")
      .update(canonical)
      .digest("hex");

    if (row.origin !== undefined) {
      if (typeof row.origin !== "string" || row.origin !== stampedOrigin) {
        this.deny(
          {
            fromAgentId,
            toAgentId,
            origin: stampedOrigin,
            payloadSha256,
            hopDepth: 0,
          },
          AGENT_ORIGIN_SPOOF_DENIED,
          `Caller-supplied origin '${String(row.origin)}' is not allowed. The bus stamps origin as '${stampedOrigin}'.`
        );
      }
    }

    const sender = this.profiles.get(fromAgentId);
    const recipient = this.profiles.get(toAgentId);
    if (!sender || !recipient) {
      const missing = !sender ? fromAgentId : toAgentId;
      this.deny(
        {
          fromAgentId,
          toAgentId,
          origin: stampedOrigin,
          payloadSha256,
          hopDepth: 0,
        },
        AGENT_NOT_FOUND,
        `Agent '${missing}' was not found.`
      );
    }
    if (!sender.enabled || !recipient.enabled) {
      const disabled = !sender.enabled ? sender.id : recipient.id;
      this.deny(
        {
          fromAgentId,
          toAgentId,
          origin: stampedOrigin,
          payloadSha256,
          hopDepth: 0,
        },
        AGENT_DISABLED,
        `Agent '${disabled}' is disabled.`
      );
    }

    let hopDepth = 1;
    let correlationId: string = crypto.randomUUID();
    if (row.correlationId !== undefined && row.parentMessageId === undefined) {
      throw new AgentError(
        AGENT_MESSAGE_INVALID,
        "Root messages receive a server-generated correlationId."
      );
    }
    let parentMessageId: string | null = null;
    let hopPath = [fromAgentId, toAgentId];

    if (row.parentMessageId !== undefined) {
      if (typeof row.parentMessageId !== "string" || !row.parentMessageId.trim()) {
        throw new AgentError(
          AGENT_MESSAGE_INVALID,
          "parentMessageId must be a message id."
        );
      }
      const parent = this.messages.require(row.parentMessageId.trim());
      if (parent.toAgentId !== fromAgentId) {
        this.deny(
          {
            fromAgentId,
            toAgentId,
            origin: stampedOrigin,
            payloadSha256,
            hopDepth: parent.hopDepth + 1,
          },
          AGENT_MESSAGING_DENIED,
          `Agent '${fromAgentId}' cannot relay message '${parent.id}'.`
        );
      }
      hopDepth = parent.hopDepth + 1;
      correlationId = parent.correlationId;
      parentMessageId = parent.id;
      hopPath = [...parent.hopPath, toAgentId];
    }

    if (fromAgentId === toAgentId || hopPath.slice(0, -1).includes(toAgentId)) {
      this.deny(
        {
          fromAgentId,
          toAgentId,
          origin: stampedOrigin,
          payloadSha256,
          hopDepth,
        },
        AGENT_MESSAGE_LOOP_DENIED,
        `Relay from '${fromAgentId}' to '${toAgentId}' would form a message loop.`
      );
    }

    const hopLimit = Math.min(maxHopDepthFor(sender), maxHopDepthFor(recipient));
    if (hopDepth > hopLimit) {
      this.deny(
        {
          fromAgentId,
          toAgentId,
          origin: stampedOrigin,
          payloadSha256,
          hopDepth,
        },
        AGENT_HOP_LIMIT_EXCEEDED,
        `Message hopDepth ${hopDepth} exceeds maxHopDepth ${hopLimit}.`
      );
    }

    if (!canSendTo(sender, toAgentId) || !canReceiveFrom(recipient, fromAgentId)) {
      this.deny(
        {
          fromAgentId,
          toAgentId,
          origin: stampedOrigin,
          payloadSha256,
          hopDepth,
        },
        AGENT_MESSAGING_DENIED,
        `Agent '${fromAgentId}' is not permitted to message '${toAgentId}'.`
      );
    }

    const message: AgentMessage = {
      id: crypto.randomUUID(),
      fromAgentId,
      toAgentId,
      origin: stampedOrigin,
      correlationId,
      hopDepth,
      payload,
      payloadSha256,
      status: "queued",
      createdAt: nowIso(),
      deliveredAt: null,
      parentMessageId,
      hopPath,
    };
    this.messages.insert(message);
    this.appendAudit(message, "agents.send", "allow", AGENT_MESSAGE_SENT);
    return message;
  }

  list(filter: AgentMessageListFilter = {}): AgentMessage[] {
    return this.messages.list(filter);
  }

  get(id: string): AgentMessage {
    return this.messages.require(id);
  }

  ack(id: string, options: { agentId?: string } = {}): AgentMessage {
    const current = this.messages.require(id);
    const agentId = typeof options.agentId === "string" ? options.agentId.trim() : "";
    if (!agentId) {
      this.appendAudit(current, "agents.messages.ack", "block", AGENT_MESSAGING_DENIED);
      throw new AgentError(
        AGENT_MESSAGING_DENIED,
        "Authenticated agentId is required to acknowledge a message."
      );
    }
    if (agentId !== current.toAgentId) {
      this.appendAudit(current, "agents.messages.ack", "block", AGENT_MESSAGING_DENIED);
      throw new AgentError(
        AGENT_MESSAGING_DENIED,
        `Agent '${agentId}' cannot acknowledge a message addressed to '${current.toAgentId}'.`
      );
    }
    const delivered = this.messages.markDelivered(id, nowIso());
    this.appendAudit(
      delivered,
      "agents.messages.ack",
      "allow",
      AGENT_MESSAGE_DELIVERED
    );
    return delivered;
  }
}

export { AGENT_MESSAGE_DENIED };
