import { PluginError } from "./errors.js";

export const VANTA_PLUGIN_API_VERSION = "1.0.0";
/** Author-facing alias for the frozen 1.0 plugin SDK contract. */
export const VANTA_API_VERSION = VANTA_PLUGIN_API_VERSION;
/** Last 0.x plugin API still accepted by the 1.0 host for bundled/legacy plugins. */
export const VANTA_PLUGIN_API_COMPAT_0X = "0.2.0";

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  build: string[];
  raw: string;
}

const VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

const PARTIAL_VERSION_RE =
  /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

export function parseSemVer(input: string): SemVer | null {
  const raw = input.trim();
  const match = VERSION_RE.exec(raw);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
    build: match[5] ? match[5].split(".") : [],
    raw,
  };
}

export function isValidSemVer(input: string): boolean {
  return parseSemVer(input) !== null;
}

function compareIdentifiers(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const left = a.prerelease[i];
    const right = b.prerelease[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const cmp = compareIdentifiers(left, right);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

interface Comparator {
  op: "=" | ">" | ">=" | "<" | "<=";
  version: SemVer;
}

interface ParsedPartial {
  major: number;
  minor: number | null;
  patch: number | null;
  prerelease: string[];
}

function parsePartial(input: string): ParsedPartial | null {
  const match = PARTIAL_VERSION_RE.exec(input.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: match[2] === undefined ? null : Number(match[2]),
    patch: match[3] === undefined ? null : Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function toSemVer(partial: ParsedPartial, raw: string): SemVer {
  return {
    major: partial.major,
    minor: partial.minor ?? 0,
    patch: partial.patch ?? 0,
    prerelease: partial.prerelease,
    build: [],
    raw,
  };
}

function caretUpper(partial: ParsedPartial): SemVer {
  if (partial.major > 0) {
    return {
      major: partial.major + 1,
      minor: 0,
      patch: 0,
      prerelease: [],
      build: [],
      raw: `${partial.major + 1}.0.0`,
    };
  }
  if ((partial.minor ?? 0) > 0 || partial.minor === null) {
    const minor = (partial.minor ?? 0) + 1;
    return {
      major: 0,
      minor,
      patch: 0,
      prerelease: [],
      build: [],
      raw: `0.${minor}.0`,
    };
  }
  return {
    major: 0,
    minor: 0,
    patch: (partial.patch ?? 0) + 1,
    prerelease: [],
    build: [],
    raw: `0.0.${(partial.patch ?? 0) + 1}`,
  };
}

function tildeUpper(partial: ParsedPartial): SemVer {
  if (partial.minor === null) {
    return {
      major: partial.major + 1,
      minor: 0,
      patch: 0,
      prerelease: [],
      build: [],
      raw: `${partial.major + 1}.0.0`,
    };
  }
  return {
    major: partial.major,
    minor: partial.minor + 1,
    patch: 0,
    prerelease: [],
    build: [],
    raw: `${partial.major}.${partial.minor + 1}.0`,
  };
}

function parseComparatorToken(token: string): Comparator[] {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new PluginError(
      "PLUGIN_INVALID_MANIFEST",
      "Empty comparator in vantaApi range."
    );
  }

  const opMatch = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(trimmed);
  if (!opMatch) {
    throw new PluginError(
      "PLUGIN_INVALID_MANIFEST",
      `Invalid vantaApi comparator '${token}'.`
    );
  }
  const op = (opMatch[1] ?? "=") as "=" | ">" | ">=" | "<" | "<=" | "^" | "~";
  const versionText = opMatch[2]!.trim();
  const partial = parsePartial(versionText);
  if (!partial) {
    throw new PluginError(
      "PLUGIN_INVALID_MANIFEST",
      `Invalid version '${versionText}' in vantaApi range.`
    );
  }
  const version = toSemVer(partial, versionText);

  switch (op) {
    case "^":
      return [
        { op: ">=", version },
        { op: "<", version: caretUpper(partial) },
      ];
    case "~":
      return [
        { op: ">=", version },
        { op: "<", version: tildeUpper(partial) },
      ];
    case "=": {
      if (partial.patch === null && partial.minor !== null) {
        const lower = toSemVer({ ...partial, patch: 0 }, versionText);
        const upper = {
          major: partial.major,
          minor: partial.minor + 1,
          patch: 0,
          prerelease: [],
          build: [],
          raw: `${partial.major}.${partial.minor + 1}.0`,
        };
        return [
          { op: ">=", version: lower },
          { op: "<", version: upper },
        ];
      }
      if (partial.minor === null) {
        const lower = toSemVer({ ...partial, minor: 0, patch: 0 }, versionText);
        const upper = {
          major: partial.major + 1,
          minor: 0,
          patch: 0,
          prerelease: [],
          build: [],
          raw: `${partial.major + 1}.0.0`,
        };
        return [
          { op: ">=", version: lower },
          { op: "<", version: upper },
        ];
      }
      return [{ op, version }];
    }
    case ">":
    case ">=":
    case "<":
    case "<=":
      return [{ op, version }];
    default: {
      const exhaustive: never = op;
      throw new PluginError(
        "PLUGIN_INVALID_MANIFEST",
        `Unsupported range operator '${String(exhaustive)}'.`
      );
    }
  }
}

function rangeIncludesPrerelease(range: string): boolean {
  return /-[0-9A-Za-z.-]+/.test(range);
}

function matchesComparator(version: SemVer, comparator: Comparator): boolean {
  if (version.prerelease.length > 0 && comparator.version.prerelease.length === 0) {
    return false;
  }
  const cmp = compareSemVer(version, comparator.version);
  switch (comparator.op) {
    case "=":
      return cmp === 0;
    case ">":
      return cmp > 0;
    case ">=":
      return cmp >= 0;
    case "<":
      return cmp < 0;
    case "<=":
      return cmp <= 0;
    default: {
      const exhaustive: never = comparator.op;
      throw new PluginError(
        "PLUGIN_INVALID_MANIFEST",
        `Unsupported comparator '${String(exhaustive)}'.`
      );
    }
  }
}

function parseRangeSet(range: string): Comparator[][] {
  const groups = range
    .split("||")
    .map((group) => group.trim())
    .filter((group) => group.length > 0);
  if (groups.length === 0) {
    throw new PluginError(
      "PLUGIN_INVALID_MANIFEST",
      "vantaApi range cannot be empty."
    );
  }
  return groups.map((group) => {
    const tokens = group.split(/\s+/).filter((token) => token.length > 0);
    if (tokens.length === 0) {
      throw new PluginError(
        "PLUGIN_INVALID_MANIFEST",
        "Empty comparator group in vantaApi range."
      );
    }
    return tokens.flatMap((token) => parseComparatorToken(token));
  });
}

export function satisfiesSemVerRange(versionInput: string, range: string): boolean {
  const version = parseSemVer(versionInput);
  if (!version) {
    throw new PluginError(
      "PLUGIN_INVALID_MANIFEST",
      `Invalid semantic version '${versionInput}'.`
    );
  }
  const sets = parseRangeSet(range);
  return sets.some((comparators) => {
    if (version.prerelease.length > 0 && !rangeIncludesPrerelease(range)) {
      return false;
    }
    return comparators.every((comparator) => matchesComparator(version, comparator));
  });
}

export interface VantaApiRangeResult {
  ok: boolean;
  current: string;
  range: string;
  reason?: string;
}

/**
 * Checks whether the current plugin API version satisfies a plugin's vantaApi range.
 */
function isTightCompat0xRange(range: string): boolean {
  const trimmed = range.trim();
  return (
    trimmed === "0.2" ||
    trimmed === "0.2.0" ||
    trimmed === "0.2.x" ||
    trimmed === "^0.2" ||
    trimmed === "^0.2.0" ||
    trimmed === "~0.2.0" ||
    trimmed === ">=0.2.0 <0.3.0"
  );
}

function hostSatisfiesPluginRange(current: string, range: string): boolean {
  if (satisfiesSemVerRange(current, range)) return true;
  const parsed = parseSemVer(current);
  // 1.x hosts keep a tight compatibility window for plugins written against 0.2.x.
  if (parsed && parsed.major === 1 && isTightCompat0xRange(range)) {
    return true;
  }
  return false;
}

export function checkVantaApiRange(
  range: string,
  current: string = VANTA_PLUGIN_API_VERSION
): VantaApiRangeResult {
  const trimmed = range.trim();
  if (!trimmed) {
    return {
      ok: false,
      current,
      range,
      reason: "vantaApi range is required.",
    };
  }
  try {
    parseRangeSet(trimmed);
    const ok = hostSatisfiesPluginRange(current, trimmed);
    if (ok) return { ok: true, current, range: trimmed };
    return {
      ok: false,
      current,
      range: trimmed,
      reason: `Plugin requires vantaApi '${trimmed}', which is incompatible with current API ${current}.`,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      current,
      range: trimmed,
      reason:
        err instanceof Error
          ? err.message
          : `Invalid vantaApi range '${trimmed}'.`,
    };
  }
}

export function assertVantaApiRange(
  range: string,
  current: string = VANTA_PLUGIN_API_VERSION
): void {
  const result = checkVantaApiRange(range, current);
  if (!result.ok) {
    throw new PluginError(
      "PLUGIN_API_INCOMPATIBLE",
      result.reason ??
        `Plugin vantaApi '${range}' is incompatible with current API ${current}.`
    );
  }
}
