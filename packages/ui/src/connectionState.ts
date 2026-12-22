import { GatewayConnectionError } from "./gateway.js";

export type ConnectionPhase =
  | "idle"
  | "connecting"
  | "online"
  | "reconnecting"
  | "offline";

export interface ConnectionSnapshot {
  phase: ConnectionPhase;
  /** Failed reconnect attempts since the connection was lost. */
  attempt: number;
  error?: GatewayConnectionError;
}

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 15_000;

/** Delay before reconnect attempt `attempt` (0-based): doubles, then caps. */
export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
}

export function asConnectionError(err: unknown): GatewayConnectionError {
  return err instanceof GatewayConnectionError
    ? err
    : new GatewayConnectionError(
        "unreachable",
        err instanceof Error ? err.message : "Couldn't reach the gateway."
      );
}

export interface ConnectionSupervisorOptions {
  connect: () => Promise<void>;
  onChange: (snapshot: ConnectionSnapshot) => void;
  /** Runs after each successful connection, before any later state change. */
  onOnline: (reconnected: boolean) => void;
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

/**
 * Owns the connection lifecycle. The first connection either succeeds or
 * reports an error to the connection screen. A connection that drops later is
 * retried with capped backoff until it returns or the token is rejected.
 */
export class ConnectionSupervisor {
  private snapshot: ConnectionSnapshot = { phase: "idle", attempt: 0 };
  private timer: unknown = null;
  private inFlight = false;
  private stopped = false;

  constructor(private readonly options: ConnectionSupervisorOptions) {}

  async start(): Promise<void> {
    this.update({ phase: "connecting", attempt: 0 });
    try {
      await this.options.connect();
    } catch (err: unknown) {
      if (this.stopped) return;
      this.update({ phase: "offline", attempt: 0, error: asConnectionError(err) });
      return;
    }
    if (this.stopped) return;
    this.update({ phase: "online", attempt: 0 });
    this.options.onOnline(false);
  }

  /** Call when an established connection closes unexpectedly. */
  handleClose(): void {
    if (this.stopped || this.snapshot.phase !== "online") return;
    this.scheduleRetry(0);
  }

  retryNow(): void {
    if (this.stopped || this.inFlight || this.snapshot.phase !== "reconnecting") return;
    this.clearTimer();
    void this.reconnect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  private scheduleRetry(attempt: number, error?: GatewayConnectionError): void {
    this.update({ phase: "reconnecting", attempt, error });
    const schedule = this.options.schedule ?? ((run, ms) => setTimeout(run, ms));
    this.timer = schedule(() => {
      this.timer = null;
      void this.reconnect();
    }, reconnectDelay(attempt));
  }

  private async reconnect(): Promise<void> {
    this.inFlight = true;
    try {
      await this.options.connect();
    } catch (err: unknown) {
      if (this.stopped) return;
      const error = asConnectionError(err);
      if (error.kind === "unauthorized") {
        // Retrying cannot fix a rejected token.
        this.update({ phase: "offline", attempt: 0, error });
        return;
      }
      this.scheduleRetry(this.snapshot.attempt + 1, error);
      return;
    } finally {
      this.inFlight = false;
    }
    if (this.stopped) return;
    this.update({ phase: "online", attempt: 0 });
    this.options.onOnline(true);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    const cancel =
      this.options.cancel ??
      ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    cancel(this.timer);
    this.timer = null;
  }

  private update(next: ConnectionSnapshot): void {
    this.snapshot = next;
    this.options.onChange(next);
  }
}
