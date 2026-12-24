import { randomUUID } from "node:crypto";
import type { BotTurnIdentity } from "@vanta-prime/runtime";
export class BotEvents {
  private sequence = 0;
  private buffer: object[] = [];
  constructor(readonly identity: BotTurnIdentity) {}
  emit(type: string, payload: unknown = {}) {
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
      resyncRequired: start < 0,
      events: start < 0 ? [] : this.buffer.slice(start),
    };
  }
}
