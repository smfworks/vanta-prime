import { describe, expect, it } from "vitest";
import { scrubSecrets } from "@vanta-prime/policy";
import { sanitizeAttributes } from "../sanitize.js";

function token(prefix: string, body: string): string {
  return `${prefix}${body}`;
}

describe("secret scrubbing formats", () => {
  const cases: Array<{ name: string; value: string }> = [
    { name: "xai", value: token("xai-", "A".repeat(24)) },
    { name: "sk_live", value: token("sk_live_", "B".repeat(24)) },
    { name: "sk_test", value: token("sk_test_", "C".repeat(24)) },
    { name: "AIza", value: token("AIza", "D".repeat(24)) },
    {
      name: "jwt",
      value: `${token("eyJ", "hbGciOiJIUzI1NiJ9")}.${token("", "e30")}.${token("", "c2lnbmF0dXJl")}`,
    },
  ];

  it.each(cases)("redacts $name tokens in policy and observability sanitizers", ({ value }) => {
    expect(scrubSecrets(`prefix ${value} suffix`)).not.toContain(value);
    const sanitized = sanitizeAttributes({ note: `prefix ${value} suffix` });
    expect(JSON.stringify(sanitized)).not.toContain(value);
  });

  it("redacts expanded secret-like key names", () => {
    const sanitized = sanitizeAttributes({
      key: "visible-name",
      auth: "visible-name",
      session: "visible-name",
      signature: "visible-name",
      dsn: "visible-name",
    });
    expect(sanitized.key).toBe("[redacted]");
    expect(sanitized.auth).toBe("[redacted]");
    expect(sanitized.session).toBe("[redacted]");
    expect(sanitized.signature).toBe("[redacted]");
    expect(sanitized.dsn).toBe("[redacted]");
  });

  it("keeps benign identifiers readable while redacting secret keys", () => {
    const sanitized = sanitizeAttributes({
      sessionId: "sess-1",
      keyId: "ops-1",
      session: "secret-session",
      sessionToken: "secret-token",
      apiKey: "secret-api",
      privateKey: "secret-private",
      key: "secret-key",
      auth: "secret-auth",
      authorization: "secret-authorization",
      signature: "secret-signature",
      dsn: "secret-dsn",
    });
    expect(sanitized.sessionId).toBe("sess-1");
    expect(sanitized.keyId).toBe("ops-1");
    expect(sanitized.session).toBe("[redacted]");
    expect(sanitized.sessionToken).toBe("[redacted]");
    expect(sanitized.apiKey).toBe("[redacted]");
    expect(sanitized.privateKey).toBe("[redacted]");
    expect(sanitized.key).toBe("[redacted]");
    expect(sanitized.auth).toBe("[redacted]");
    expect(sanitized.authorization).toBe("[redacted]");
    expect(sanitized.signature).toBe("[redacted]");
    expect(sanitized.dsn).toBe("[redacted]");
  });
});
