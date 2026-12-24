import { randomUUID } from "node:crypto";
import type { BotTurnIdentity } from "@vanta-prime/runtime";
export class BotEvents {
  private closed = false;
  finish(type: string, payload?: unknown) {
    this.emit(type, payload);
    this.closed = true;
  }
  // Replay is bounded. Keep a bounded text snapshot for clients returning after cursor expiry.
  private partial = "";
  snapshot() {
    return this.partial;
  }
  private sequence = 0;
  private buffer: object[] = [];
  constructor(readonly identity: BotTurnIdentity) {}
  emit(type: string, payload: unknown = {}) {
    if (this.closed) return;
    if (
      type === "chat.delta" &&
      payload &&
      typeof payload === "object" &&
      "delta" in payload &&
      typeof payload.delta === "string"
    ) {
      this.partial = (this.partial + payload.delta).slice(-65536);
    }
    this.buffer.push({
      ...this.identity,
      version: 1,
      eventId: randomUUID(),
      sequence: ++this.sequence,
      timestamp: new Date().toISOString(),
      type,
      payload,
    });
    if (this.buffer.length > 256) this.buffer.shift();
  }
  replay(after = 0) {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.sequence)
      throw new Error("Invalid cursor");
    const start = after - this.sequence + this.buffer.length;
    return {
      cursor: this.sequence,
      ...(start < 0 && this.partial ? { partial: this.partial } : {}),
      resyncRequired: start < 0,
      events: start < 0 ? [] : this.buffer.slice(start),
    };
  }
}
