import dns from "node:dns/promises";
import net from "node:net";

export type DnsLookupAddress = {
  address: string;
  family: number;
};

export type DnsLookup = (
  hostname: string
) => Promise<readonly DnsLookupAddress[]>;

export class OutboundNetworkError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OutboundNetworkError";
    this.code = code;
  }
}

const PRIVATE_NETWORK = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  PRIVATE_NETWORK.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
] as const) {
  PRIVATE_NETWORK.addSubnet(address, prefix, "ipv6");
}
const MAPPED_IPV4 = new net.BlockList();
MAPPED_IPV4.addSubnet("::ffff:0:0", 96, "ipv6");

export function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function normalizeAllowlistHost(host: string): string {
  return stripIpv6Brackets(host.trim().toLowerCase());
}

/**
 * Shared host matcher used by the outbound allowlist hook and by web_fetch
 * redirect re-validation so the two cannot drift.
 */
export function hostMatchesAllowlist(
  host: string,
  allowlist: readonly string[]
): boolean {
  const normalizedHost = normalizeAllowlistHost(host);
  return allowlist.some((entry) => {
    const pattern = normalizeAllowlistHost(entry);
    if (!pattern) return false;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1); // ".example.com"
      return (
        normalizedHost.endsWith(suffix) && normalizedHost.length > suffix.length
      );
    }
    if (pattern.startsWith(".")) {
      return (
        normalizedHost.endsWith(pattern) && normalizedHost.length > pattern.length
      );
    }
    return normalizedHost === pattern;
  });
}

function ipv4FromMappedIpv6(address: string): string | undefined {
  const lower = address.toLowerCase();
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted && net.isIP(dotted[1]) === 4) return dotted[1];

  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }

  const expanded =
    /^0:0:0:0:0:ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower) ??
    /^0:0:0:0:0:ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (!expanded) return undefined;
  if (expanded[2] === undefined && net.isIP(expanded[1]) === 4) {
    return expanded[1];
  }
  if (expanded[2] !== undefined) {
    const hi = Number.parseInt(expanded[1], 16);
    const lo = Number.parseInt(expanded[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return undefined;
}

/**
 * True when the address is a non-global, private, loopback, link-local,
 * multicast, documentation, or otherwise special-use IPv4/IPv6 address.
 * IPv4-mapped IPv6 addresses are unwrapped and validated as IPv4.
 */
export function isBlockedIpAddress(address: string): boolean {
  const bare = stripIpv6Brackets(address.trim());
  const mapped = ipv4FromMappedIpv6(bare);
  if (mapped) return PRIVATE_NETWORK.check(mapped, "ipv4");

  const family = net.isIP(bare);
  if (family === 4) return PRIVATE_NETWORK.check(bare, "ipv4");
  if (family === 6) {
    // Check mapped addresses only as IPv6 so Node's BlockList does not treat
    // ordinary IPv4 literals as ::ffff:0:0/96 members.
    if (MAPPED_IPV4.check(bare, "ipv6")) return true;
    return PRIVATE_NETWORK.check(bare, "ipv6");
  }
  return false;
}

export function parseHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new OutboundNetworkError(
      "INVALID_URL",
      "url must be a valid HTTP or HTTPS URL."
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OutboundNetworkError(
      "UNSUPPORTED_URL_SCHEME",
      "Only http and https URLs are supported."
    );
  }
  if (!parsed.hostname) {
    throw new OutboundNetworkError(
      "URL_HOST_REQUIRED",
      "URL must include a hostname."
    );
  }
  return parsed;
}

export async function defaultDnsLookup(
  hostname: string
): Promise<readonly DnsLookupAddress[]> {
  return dns.lookup(hostname, { all: true });
}

export interface OutboundTargetOptions {
  allowlist?: readonly string[];
  allowPrivateNetwork?: boolean;
  lookup?: DnsLookup;
}

/**
 * Validates scheme, optional allowlist membership, literal blocked IPs, and
 * DNS results. Fails closed when lookup fails, returns no addresses, or any
 * resolved address is blocked.
 */
export async function assertSafeOutboundTarget(
  rawUrl: string,
  options: OutboundTargetOptions = {}
): Promise<URL> {
  const parsed = parseHttpUrl(rawUrl);
  const hostname = stripIpv6Brackets(parsed.hostname);
  const allowlist = options.allowlist ?? [];
  if (allowlist.length > 0 && !hostMatchesAllowlist(hostname, allowlist)) {
    throw new OutboundNetworkError(
      "DOMAIN_NOT_ALLOWLISTED",
      `Host '${hostname}' is not in the outbound domain allowlist.`
    );
  }

  if (options.allowPrivateNetwork) return parsed;

  if (net.isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new OutboundNetworkError(
        "PRIVATE_NETWORK_BLOCKED",
        `Host '${hostname}' is a blocked private or special-use address.`
      );
    }
    return parsed;
  }

  const lookup = options.lookup ?? defaultDnsLookup;
  let records: readonly DnsLookupAddress[];
  try {
    records = await lookup(hostname);
  } catch {
    throw new OutboundNetworkError(
      "DNS_LOOKUP_FAILED",
      `DNS lookup failed for host '${hostname}'.`
    );
  }
  if (!records.length) {
    throw new OutboundNetworkError(
      "DNS_LOOKUP_FAILED",
      `Host '${hostname}' did not resolve to an address.`
    );
  }
  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new OutboundNetworkError(
        "PRIVATE_NETWORK_BLOCKED",
        `Host '${hostname}' resolves to a blocked private or special-use address.`
      );
    }
  }
  return parsed;
}

/** Pin the local alias to a literal so binding never depends on DNS. */
export function loopbackBindHost(host: string): string {
  if (host === "localhost") return "127.0.0.1";
  if (host === "::1" || (net.isIPv4(host) && host.startsWith("127."))) return host;
  throw new Error("Gateway host must be a loopback address.");
}
