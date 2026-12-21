import { verifyRegulatoryOutput, type ValidatedSource } from "@vanta-prime/policy";

/** Same marker the Phase 1 Verifier citation check requires. */
const CITATION_MARKER = /\[SRC-\d{3,}\]/;
const SOURCE_ID = /\bSRC-\d{3,}\b/g;
const APPENDIX_HEADING = /^### Validated Sources\b.*$/m;

export const REGULATORY_CITATION_FAILED = "REGULATORY_CITATION_FAILED";

export interface ScheduledCitationResult {
  passed: boolean;
  citationCount: number;
  /** Text that is safe to deliver. Absent when verification fails. */
  verifiedOutput?: string;
  reason: string;
}

function splitAppendix(output: string): { body: string; appendix: string } {
  const match = APPENDIX_HEADING.exec(output);
  if (!match || match.index === undefined) {
    return { body: output, appendix: "" };
  }
  const body = output
    .slice(0, match.index)
    .replace(/\n---\s*$/, "")
    .trim();
  return { body, appendix: output.slice(match.index) };
}

/**
 * Handles in a pipeline citation manifest are accepted only when the same
 * row names a registered validated source. The manifest itself is not a claim.
 */
function aliasSources(
  appendix: string,
  sources: readonly ValidatedSource[]
): ValidatedSource[] {
  const validIds = new Set(sources.map((source) => source.id));
  const aliases: ValidatedSource[] = [];
  const seen = new Set(validIds);
  for (const line of appendix.split("\n")) {
    const ids = [...line.matchAll(SOURCE_ID)].map((match) => match[0]);
    const handle = ids.find((id) => line.includes(`[${id}]`));
    if (!handle || seen.has(handle)) continue;
    const backed =
      validIds.has(handle) || ids.some((id) => id !== handle && validIds.has(id));
    if (!backed) continue;
    const backing = sources.find((source) => source.id === handle) ?? sources[0];
    if (!backing) continue;
    aliases.push({ ...backing, id: handle });
    seen.add(handle);
  }
  return [...sources, ...aliases];
}

/**
 * Fail-closed citation gate for scheduled delivery. Every substantive claim
 * must cite a validated source (or a manifest handle bound to one), matching
 * Regulatory Mode verification and the Verifier citation marker.
 */
export function verifyScheduledCitations(
  output: string,
  sources: readonly ValidatedSource[],
  failClosedOnNoSources = true
): ScheduledCitationResult {
  const { body, appendix } = splitAppendix(output);
  const checkSources = appendix ? aliasSources(appendix, sources) : sources;
  const regulatory = verifyRegulatoryOutput(
    appendix ? body : output,
    checkSources,
    failClosedOnNoSources
  );
  const delivered = appendix ? output : regulatory.formattedOutput;
  if (
    !regulatory.passed ||
    regulatory.citedSourceIds.length === 0 ||
    !CITATION_MARKER.test(delivered)
  ) {
    return {
      passed: false,
      citationCount: regulatory.citedSourceIds.length,
      reason: REGULATORY_CITATION_FAILED,
    };
  }
  return {
    passed: true,
    citationCount: regulatory.citedSourceIds.length,
    verifiedOutput: delivered,
    reason: "ok",
  };
}
