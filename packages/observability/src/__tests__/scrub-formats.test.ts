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
      accessToken: "visible-name",
      refreshToken: "visible-name",
      refresh_token: "visible-name",
      authToken: "visible-name",
      bearerToken: "visible-name",
      clientSecret: "visible-name",
      secretKey: "visible-name",
      "x-api-key": "visible-name",
      credentials: "visible-name",
      cookies: "visible-name",
      password_hash: "visible-name",
      apikey: "visible-name",
      APIKEY: "visible-name",
      accesstoken: "visible-name",
      privatekey: "visible-name",
      sessiontoken: "visible-name",
      clientsecret: "visible-name",
      authtoken: "visible-name",
      secretkey: "visible-name",
      jwt: "visible-name",
      jwtToken: "visible-name",
      passphrase: "visible-name",
    });
    expect(sanitized.key).toBe("[redacted]");
    expect(sanitized.auth).toBe("[redacted]");
    expect(sanitized.session).toBe("[redacted]");
    expect(sanitized.signature).toBe("[redacted]");
    expect(sanitized.dsn).toBe("[redacted]");
    expect(sanitized.accessToken).toBe("[redacted]");
    expect(sanitized.refreshToken).toBe("[redacted]");
    expect(sanitized.refresh_token).toBe("[redacted]");
    expect(sanitized.authToken).toBe("[redacted]");
    expect(sanitized.bearerToken).toBe("[redacted]");
    expect(sanitized.clientSecret).toBe("[redacted]");
    expect(sanitized.secretKey).toBe("[redacted]");
    expect(sanitized["x-api-key"]).toBe("[redacted]");
    expect(sanitized.credentials).toBe("[redacted]");
    expect(sanitized.cookies).toBe("[redacted]");
    expect(sanitized.password_hash).toBe("[redacted]");
    expect(sanitized.apikey).toBe("[redacted]");
    expect(sanitized.APIKEY).toBe("[redacted]");
    expect(sanitized.accesstoken).toBe("[redacted]");
    expect(sanitized.privatekey).toBe("[redacted]");
    expect(sanitized.sessiontoken).toBe("[redacted]");
    expect(sanitized.clientsecret).toBe("[redacted]");
    expect(sanitized.authtoken).toBe("[redacted]");
    expect(sanitized.secretkey).toBe("[redacted]");
    expect(sanitized.jwt).toBe("[redacted]");
    expect(sanitized.jwtToken).toBe("[redacted]");
    expect(sanitized.passphrase).toBe("[redacted]");
  });

  it("keeps benign identifiers readable while redacting secret keys", () => {
    const sanitized = sanitizeAttributes({
      sessionId: "sess-1",
      keyId: "ops-1",
      tokenCount: 3,
      authType: "ticket",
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
    expect(sanitized.tokenCount).toBe(3);
    expect(sanitized.authType).toBe("ticket");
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
