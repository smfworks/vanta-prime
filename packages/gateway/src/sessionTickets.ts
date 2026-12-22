import crypto from "node:crypto";

export const DEFAULT_TICKET_TTL_MS = 45_000;
export const TICKET_HEADER = "x-vanta-ticket";

export interface IssuedTicket {
  ticket: string;
  expiresAt: string;
}

export interface TicketRecord {
  expiresAtMs: number;
  agentId?: string;
}

export class SessionTicketStore {
  private readonly tickets = new Map<string, TicketRecord>();
  private readonly ttlMs: number;
  private pruneTimer: ReturnType<typeof setInterval> | undefined;

  constructor(ttlMs = DEFAULT_TICKET_TTL_MS) {
    if (!Number.isInteger(ttlMs) || ttlMs < 1) {
      throw new Error("Ticket TTL must be a positive integer.");
    }
    this.ttlMs = ttlMs;
    this.pruneTimer = setInterval(() => {
      this.pruneExpired();
    }, Math.max(1_000, Math.min(this.ttlMs, 15_000)));
    this.pruneTimer.unref?.();
  }

  get ttl(): number {
    return this.ttlMs;
  }

  issue(now = Date.now(), agentId?: string): IssuedTicket {
    this.pruneExpired(now);
    const ticket = crypto.randomBytes(32).toString("hex");
    const expiresAtMs = now + this.ttlMs;
    const boundAgentId = agentId?.trim();
    this.tickets.set(ticket, {
      expiresAtMs,
      ...(boundAgentId ? { agentId: boundAgentId } : {}),
    });
    return {
      ticket,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  /**
   * Consume a ticket on first use. Replay, unknown, and expired tickets fail.
   * The ticket is deleted even when it is already expired.
   */
  consume(ticket: string | undefined, now = Date.now()): boolean {
    return this.consumeRecord(ticket, now) !== undefined;
  }

  consumeRecord(ticket: string | undefined, now = Date.now()): TicketRecord | undefined {
    if (!ticket) return undefined;
    this.pruneExpired(now);
    const record = this.tickets.get(ticket);
    if (!record) return undefined;
    this.tickets.delete(ticket);
    if (record.expiresAtMs <= now) return undefined;
    return record;
  }

  pruneExpired(now = Date.now()): void {
    for (const [ticket, record] of this.tickets) {
      if (record.expiresAtMs <= now) {
        this.tickets.delete(ticket);
      }
    }
  }

  close(): void {
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = undefined;
    }
    this.tickets.clear();
  }
}

export function extractTicket(req: {
  headers?: Record<string, unknown>;
  url?: string;
}): string | undefined {
  const header = req.headers?.[TICKET_HEADER];
  if (typeof header === "string" && header.trim().length > 0) {
    return header.trim();
  }
  if (typeof req.url === "string") {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const queryTicket = url.searchParams.get("ticket");
      if (queryTicket) return queryTicket;
    } catch {
      // ignore malformed URL
    }
  }
  return undefined;
}
