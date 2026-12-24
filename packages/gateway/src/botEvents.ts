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
  private buffer: { frame: string; bytes: number }[] = [];
  private retainedBytes = 0;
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
    const event = {
      ...this.identity,
      version: 1,
      eventId: randomUUID(),
      sequence: ++this.sequence,
      timestamp: new Date().toISOString(),
      type,
      payload,
    };
    // Keep a contiguous replay suffix. An oversized frame expires older cursors.
    let frame: string;
    try {
      frame = JSON.stringify(event);
    } catch {
      // A non-JSON provider result must not strand the run in finish().
      this.buffer = [];
      this.retainedBytes = 0;
      return;
    }
    const bytes = Buffer.byteLength(frame);
    this.buffer.push({ frame, bytes });
    this.retainedBytes += bytes;
    while (this.buffer.length > 256 || this.retainedBytes > 1024 * 1024) {
      this.retainedBytes -= this.buffer.shift()!.bytes;
    }
  }
  replay(after = 0) {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.sequence)
      throw new Error("Invalid cursor");
    const start = after - this.sequence + this.buffer.length;
    return {
      cursor: this.sequence,
      ...(start < 0 && this.partial ? { partial: this.partial } : {}),
      resyncRequired: start < 0,
      events: start < 0 ? [] : this.buffer.slice(start).map(({ frame }) => JSON.parse(frame) as object),
    };
  }
}
