import { describe, expect, it } from "vitest";
import {
  assertSafeOutboundTarget,
  hostMatchesAllowlist,
  isBlockedIpAddress,
  OutboundNetworkError,
  parseHttpUrl,
} from "../index.js";

describe("blocked IP detection", () => {
  it.each([
    "127.0.0.1",
    "0.0.0.0",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "100.64.0.1",
    "169.254.169.254",
    "192.0.2.1",
    "198.51.100.1",
    "203.0.113.1",
    "198.18.0.1",
    "224.0.0.1",
    "240.0.0.1",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "[::ffff:127.0.0.1]",
  ])("blocks special-use address %s", (address) => {
    expect(isBlockedIpAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888", "::ffff:8.8.8.8"])(
    "allows global address %s",
    (address) => {
      expect(isBlockedIpAddress(address)).toBe(false);
    }
  );
});

describe("HTTP URL parsing", () => {
  it("allows http and https", () => {
    expect(parseHttpUrl("https://example.com/path").hostname).toBe("example.com");
    expect(parseHttpUrl("http://example.com/path").protocol).toBe("http:");
  });

  it.each(["file:///etc/passwd", "ftp://example.com/file", "gopher://example.com/"])(
    "rejects non-http(s) scheme %s",
    (url) => {
      expect(() => parseHttpUrl(url)).toThrow(OutboundNetworkError);
      try {
        parseHttpUrl(url);
      } catch (err) {
        expect((err as OutboundNetworkError).code).toBe("UNSUPPORTED_URL_SCHEME");
      }
    }
  );
});

describe("shared allowlist matching", () => {
  it("matches exact, suffix, and wildcard hosts", () => {
    expect(hostMatchesAllowlist("api.example.com", ["api.example.com"])).toBe(true);
    expect(hostMatchesAllowlist("www.nist.gov", ["*.gov"])).toBe(true);
    expect(hostMatchesAllowlist("evil.example.com", ["api.example.com"])).toBe(false);
    expect(hostMatchesAllowlist("[::1]", ["::1"])).toBe(true);
  });
});

describe("assertSafeOutboundTarget", () => {
  it.each([
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
  ])("blocks literal private URL %s by default", async (url) => {
    await expect(assertSafeOutboundTarget(url)).rejects.toMatchObject({
      code: "PRIVATE_NETWORK_BLOCKED",
    });
  });

  it("fails closed when DNS returns a private address", async () => {
    await expect(
      assertSafeOutboundTarget("https://internal.example/", {
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      })
    ).rejects.toMatchObject({ code: "PRIVATE_NETWORK_BLOCKED" });
  });

  it("fails closed when any DNS record is private", async () => {
    await expect(
      assertSafeOutboundTarget("https://mixed.example/", {
        lookup: async () => [
          { address: "8.8.8.8", family: 4 },
          { address: "10.0.0.1", family: 4 },
        ],
      })
    ).rejects.toMatchObject({ code: "PRIVATE_NETWORK_BLOCKED" });
  });

  it("fails closed when DNS lookup fails or returns no records", async () => {
    await expect(
      assertSafeOutboundTarget("https://missing.example/", {
        lookup: async () => {
          throw new Error("ENOTFOUND");
        },
      })
    ).rejects.toMatchObject({ code: "DNS_LOOKUP_FAILED" });

    await expect(
      assertSafeOutboundTarget("https://empty.example/", {
        lookup: async () => [],
      })
    ).rejects.toMatchObject({ code: "DNS_LOOKUP_FAILED" });
  });

  it("enforces a configured allowlist", async () => {
    await expect(
      assertSafeOutboundTarget("https://evil.example/", {
        allowlist: ["allowed.example"],
        lookup: async () => [{ address: "8.8.8.8", family: 4 }],
      })
    ).rejects.toMatchObject({ code: "DOMAIN_NOT_ALLOWLISTED" });
  });

  it("blocks a private IP even when that address is allowlisted", async () => {
    await expect(
      assertSafeOutboundTarget("http://127.0.0.1/", {
        allowlist: ["127.0.0.1"],
      })
    ).rejects.toMatchObject({ code: "PRIVATE_NETWORK_BLOCKED" });
  });

  it("allows a public host that resolves to a global address", async () => {
    const parsed = await assertSafeOutboundTarget("https://example.com/docs", {
      lookup: async () => [{ address: "8.8.8.8", family: 4 }],
    });
    expect(parsed.hostname).toBe("example.com");
  });
});
