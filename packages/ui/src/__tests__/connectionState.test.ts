import { describe, expect, it, vi } from "vitest";
import {
  ConnectionSupervisor,
  RECONNECT_MAX_MS,
  reconnectDelay,
  type ConnectionSnapshot,
} from "../connectionState.js";
import {
  GatewayConnectionError,
  isLocalGateway,
  normalizeGatewayAddress,
  resolveGatewayHttpBase,
} from "../gateway.js";

const unreachable = () => new GatewayConnectionError("unreachable", "down");
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function setup(connect: () => Promise<void>) {
  const states: ConnectionSnapshot[] = [];
  const timers: Array<{ run: () => void; ms: number; cancelled: boolean }> = [];
  const onOnline = vi.fn();
  const supervisor = new ConnectionSupervisor({
    connect,
    onOnline,
    onChange: (next) => states.push(next),
    schedule: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return timer;
    },
    cancel: (timer) => {
      (timer as { cancelled: boolean }).cancelled = true;
    },
  });
  const last = () => states[states.length - 1]!;
  return { supervisor, states, timers, onOnline, last };
}

describe("connection lifecycle", () => {
  it("doubles the reconnect delay up to a cap", () => {
    expect([0, 1, 2, 3].map(reconnectDelay)).toEqual([500, 1000, 2000, 4000]);
    expect(reconnectDelay(50)).toBe(RECONNECT_MAX_MS);
  });

  it("reports a failed first connection without retrying", async () => {
    const { supervisor, timers, onOnline, last } = setup(() => Promise.reject(unreachable()));
    await supervisor.start();
    expect(last()).toMatchObject({ phase: "offline", error: { kind: "unreachable" } });
    expect(timers).toHaveLength(0);
    expect(onOnline).not.toHaveBeenCalled();
  });

  it("reconnects with backoff after an unexpected close", async () => {
    const connect = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(unreachable())
      .mockRejectedValueOnce(unreachable())
      .mockResolvedValueOnce();
    const { supervisor, timers, onOnline, last } = setup(connect);
    await supervisor.start();
    expect(onOnline).toHaveBeenLastCalledWith(false);

    supervisor.handleClose();
    expect(last().phase).toBe("reconnecting");
    for (let i = 0; i < 3; i++) {
      timers[i]!.run();
      await flush();
    }
    expect(timers.map((timer) => timer.ms)).toEqual([500, 1000, 2000]);
    expect(last()).toEqual({ phase: "online", attempt: 0 });
    expect(onOnline).toHaveBeenLastCalledWith(true);
  });

  it("stops retrying when the token is rejected", async () => {
    const connect = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new GatewayConnectionError("unauthorized", "401"));
    const { supervisor, timers, last } = setup(connect);
    await supervisor.start();
    supervisor.handleClose();
    timers[0]!.run();
    await flush();
    expect(last()).toMatchObject({ phase: "offline", error: { kind: "unauthorized" } });
    expect(timers).toHaveLength(1);
  });

  it("retries at once on request, and only once at a time", async () => {
    const connect = vi.fn<() => Promise<void>>().mockResolvedValue();
    const { supervisor, timers, last } = setup(connect);
    await supervisor.start();
    supervisor.handleClose();
    supervisor.retryNow();
    supervisor.retryNow();
    await flush();
    expect(timers[0]!.cancelled).toBe(true);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(last().phase).toBe("online");
  });

  it("goes quiet after stop", async () => {
    const { supervisor, states, timers } = setup(() => Promise.resolve());
    await supervisor.start();
    supervisor.handleClose();
    supervisor.stop();
    const count = states.length;
    supervisor.handleClose();
    supervisor.retryNow();
    expect(timers[0]!.cancelled).toBe(true);
    expect(states).toHaveLength(count);
  });
});

describe("gateway address", () => {
  it("normalizes what an operator might type", () => {
    expect(normalizeGatewayAddress(" 127.0.0.1:18789 ")).toBe("http://127.0.0.1:18789");
    expect(normalizeGatewayAddress("localhost:18789")).toBe("http://localhost:18789");
    expect(normalizeGatewayAddress("ws://127.0.0.1:9000/path")).toBe("http://127.0.0.1:9000");
    expect(normalizeGatewayAddress("wss://gateway.example.com")).toBe(
      "https://gateway.example.com"
    );
    for (const bad of ["", "not an address", "ftp://example.com", "http://", "host:port"]) {
      expect(normalizeGatewayAddress(bad)).toBeNull();
    }
  });

  it("prefers a saved address, then the build setting, then port 18789", () => {
    const page = { hostname: "127.0.0.1", injectedPort: null };
    expect(resolveGatewayHttpBase(page)).toBe("http://127.0.0.1:18789");
    const configured = "ws://gateway.example.com:9000";
    expect(resolveGatewayHttpBase({ ...page, configured })).toBe(
      "http://gateway.example.com:9000"
    );
    expect(
      resolveGatewayHttpBase({ ...page, configured, saved: "http://127.0.0.1:7000" })
    ).toBe("http://127.0.0.1:7000");
    expect(resolveGatewayHttpBase({ ...page, saved: "not an address" })).toBe(
      "http://127.0.0.1:18789"
    );
  });

  it("uses the page's own origin when the gateway served it, on any port", () => {
    const page = {
      hostname: "127.0.0.1",
      injectedPort: null,
      servedOrigin: "http://127.0.0.1:5000",
    };
    expect(resolveGatewayHttpBase(page)).toBe("http://127.0.0.1:5000");
    expect(resolveGatewayHttpBase({ ...page, configured: "http://127.0.0.1:9000" })).toBe(
      "http://127.0.0.1:5000"
    );
    // An address saved on the connection screen still wins.
    expect(resolveGatewayHttpBase({ ...page, saved: "http://127.0.0.1:7000" })).toBe(
      "http://127.0.0.1:7000"
    );
    // The Vite dev server and other static hosts have no marker.
    expect(resolveGatewayHttpBase({ ...page, servedOrigin: null })).toBe(
      "http://127.0.0.1:18789"
    );
  });

  it("labels only loopback hosts as local", () => {
    for (const local of ["http://127.0.0.1:1", "http://localhost:1", "http://[::1]:1"]) {
      expect(isLocalGateway(local)).toBe(true);
    }
    for (const remote of ["https://gateway.example.com", "http://127.0.0.1.example.com"]) {
      expect(isLocalGateway(remote)).toBe(false);
    }
  });
});
