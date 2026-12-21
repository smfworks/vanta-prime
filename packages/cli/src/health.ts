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

export async function fetchHealth(
  host: string,
  port: number,
  timeoutMs = 1500
): Promise<HealthPayload> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://${host}:${port}/health`, {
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
  timeoutMs = 8000
): Promise<HealthPayload> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "Gateway did not become ready.";
  while (Date.now() < deadline) {
    try {
      return await fetchHealth(host, port, 750);
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`Gateway health check timed out: ${lastError}`);
}
