import type { ValidatedSource } from "./settings.js";

export interface RegulatoryVerificationResult {
  passed: boolean;
  citedSourceIds: string[];
  invalidSourceIds: string[];
  uncitedLines: string[];
  formattedOutput: string;
}

const CITATION_REGEX = /\[(SRC-\d{3,})\]/g;

/**
 * Verifies that every substantive statement in a Regulatory Mode response
 * references a pre-validated source ID and contains zero fabricated citations.
 */
export function verifyRegulatoryOutput(
  draftText: string,
  validatedSources: readonly ValidatedSource[],
  failClosedOnNoSources = true
): RegulatoryVerificationResult {
  if (validatedSources.length === 0 && failClosedOnNoSources) {
    return {
      passed: false,
      citedSourceIds: [],
      invalidSourceIds: [],
      uncitedLines: [],
      formattedOutput:
        "REGULATORY_HOLD: No validated sources are registered for this request. Unable to generate an evidence-backed response.",
    };
  }

  const validMap = new Map(validatedSources.map((s) => [s.id, s]));
  const citedSet = new Set<string>();
  const invalidSet = new Set<string>();
  const uncitedLines: string[] = [];

  const lines = draftText
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith("#") &&
        l !== "---" &&
        !/^\*\*\[SRC-\d{3,}\]\*\*/.test(l) &&
        !l.startsWith("### Validated Sources")
    );

  for (const line of lines) {
    const matches = [...line.matchAll(CITATION_REGEX)];
    if (matches.length === 0) {
      uncitedLines.push(line);
      continue;
    }
    for (const match of matches) {
      const id = match[1];
      if (validMap.has(id)) {
        citedSet.add(id);
      } else {
        invalidSet.add(id);
      }
    }
  }

  const passed =
    invalidSet.size === 0 && uncitedLines.length === 0 && citedSet.size > 0;

  if (!passed) {
    return {
      passed: false,
      citedSourceIds: [...citedSet],
      invalidSourceIds: [...invalidSet],
      uncitedLines,
      formattedOutput: [
        "REGULATORY_VERIFICATION_FAILED: Output blocked to prevent unverified or hallucinated claims.",
        invalidSet.size > 0
          ? `Invalid citation IDs detected: ${[...invalidSet].join(", ")}`
          : null,
        uncitedLines.length > 0
          ? `Uncited statements detected (${uncitedLines.length}).`
          : null,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  const referencesBlock = [
    "",
    "---",
    "### Validated Sources",
    ...[...citedSet].map((id) => {
      const src = validMap.get(id)!;
      return `- **[${src.id}]** ${src.title} — \`${src.uri}\` (Approved by ${src.approvedBy})`;
    }),
  ].join("\n");

  return {
    passed: true,
    citedSourceIds: [...citedSet],
    invalidSourceIds: [],
    uncitedLines: [],
    formattedOutput: `${draftText.trim()}\n${referencesBlock}`,
  };
}
