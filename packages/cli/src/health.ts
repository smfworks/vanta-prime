export interface HealthPayload {
  ok?: boolean;
  status?: string;
  lockdown?: {
    active?: boolean;
    reason?: string;
  };
  integrity?: {
    ok?: boolean;
    lockdown?: { active?: boolean; reason?: string };
    auditChainValid?: boolean;
    sourcesValid?: boolean;
  };
}

/** The address a local client should use. Wildcard binds are reached over loopback. */
export function gatewayOrigin(host: string, port: number): string {
  const target = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
  return `http://${target.includes(":") ? `[${target}]` : target}:${port}`;
}

/**
 * Other local tools also answer /health with JSON, so check for the fields only
 * a Vanta Prime gateway sends before trusting it with the operator token.
 */
export function isVantaHealth(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const { ok, status, lockdown, integrity } = payload as Record<string, unknown>;
  return (
    typeof ok === "boolean" &&
    typeof status === "string" &&
    typeof lockdown === "object" &&
    lockdown !== null &&
    typeof integrity === "object" &&
    integrity !== null
  );
}

/** Whether the gateway serves the Operator Console page itself. */
export async function fetchConsoleStatus(
  host: string,
  port: number,
  timeoutMs = 3000
): Promise<{ available: boolean; status: number }> {
  const response = await fetch(`${gatewayOrigin(host, port)}/`, {
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const html = (response.headers.get("content-type") ?? "").startsWith("text/html");
  await response.body?.cancel();
  return { available: response.status === 200 && html, status: response.status };
}

export async function fetchHealth(
  host: string,
  port: number,
  timeoutMs = 1500
): Promise<HealthPayload> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${gatewayOrigin(host, port)}/health`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Health check failed with HTTP ${response.status}.`);
    }
    return (await response.json()) as HealthPayload;
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForHealth(
  host: string,
  port: number,
  timeoutMs = 8000,
  /** Return false to stop early, for example when the gateway process has died. */
  keepWaiting: () => boolean = () => true
): Promise<HealthPayload> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "Gateway did not become ready.";
  while (Date.now() < deadline) {
    try {
      return await fetchHealth(host, port, 750);
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
      if (!keepWaiting()) throw new Error("Gateway process exited before becoming ready.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`Gateway health check timed out: ${lastError}`);
}
