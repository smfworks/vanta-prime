import type { RetrievedChunk } from "@vanta-prime/sources";

export const HANDLE_REGEX = /\[(SRC-\d{3,})\]/g;

export interface PassageHandle {
  handle: string;
  sourceId: string;
  title: string;
  uri: string;
  version: string;
  location: string;
  /** Provenance SHA-256 of the validated source document. */
  sha256: string;
  chunkSha256: string;
  excerpt: string;
  retrievedAt: string;
}

export function assignHandles(
  chunks: readonly RetrievedChunk[],
  retrievedAt: string
): PassageHandle[] {
  return chunks.map((chunk, index) => ({
    handle: `SRC-${String(index + 1).padStart(3, "0")}`,
    sourceId: chunk.sourceId,
    title: chunk.title,
    uri: chunk.uri,
    version: chunk.version,
    location: chunk.location,
    sha256: chunk.sourceSha256,
    chunkSha256: chunk.sha256,
    excerpt: chunk.text,
    retrievedAt,
  }));
}

export interface GroundingIssue {
  type: "fabricated_citation" | "uncited_claim" | "weak_entailment";
  detail: string;
}

export interface WeakEntailment {
  claim: string;
  handle: string;
  overlap: number;
}

export interface GroundingCheck {
  passed: boolean;
  citedHandles: string[];
  invalidHandles: string[];
  uncitedClaims: string[];
  weakEntailment: WeakEntailment[];
  issues: GroundingIssue[];
}

export interface GroundingOptions {
  /** Minimum fraction of claim content words that must appear in the cited passage. */
  minEntailmentOverlap?: number;
  entailmentVerifier?: (claim: string, passage: PassageHandle) => Promise<boolean>;
}

const WORD_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "must", "should",
  "shall", "will", "have", "has", "had", "been", "were", "was", "are", "is",
  "into", "onto", "than", "then", "when", "where", "which", "who", "whom",
  "their", "there", "these", "those", "such", "also", "only", "more", "most",
  "less", "least", "over", "under", "about", "after", "before", "between",
  "within", "without", "while", "each", "every", "any", "all", "some", "not",
  "can", "could", "would", "may", "might", "per", "its", "it", "be", "by",
  "of", "to", "in", "on", "at", "as", "or", "an", "a",
]);

export function contentTokens(text: string): string[] {
  const lowered = text
    .replace(HANDLE_REGEX, " ")
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9_-]*/g);
  if (!lowered) return [];
  return lowered.filter((token) => {
    if (WORD_STOP_WORDS.has(token)) return false;
    return token.length >= 2 || /^\d+$/.test(token);
  });
}

function lexicalOverlap(claim: string, passage: string): number {
  const claimTokens = contentTokens(claim);
  if (claimTokens.length === 0) return 1;
  const passageTokens = new Set(contentTokens(passage));
  let matched = 0;
  for (const token of claimTokens) {
    if (passageTokens.has(token)) matched++;
  }
  return matched / claimTokens.length;
}

/**
 * Splits draft prose into claim sentences, skipping headings, horizontal
 * rules, table separator rows and fenced code blocks.
 */
export function extractClaimSentences(draft: string): string[] {
  const sentences: string[] = [];
  let inCodeFence = false;

  for (const rawLine of draft.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!line) continue;
    if (line.startsWith("#")) continue;
    if (/^-{3,}$/.test(line) || /^\*{3,}$/.test(line)) continue;
    if (/^\|?[\s:|-]+\|?$/.test(line)) continue;

    const stripped = line.replace(/^[-*+]\s+/, "").replace(/^\d+\.\s+/, "");
    for (const part of stripped.split(/(?<=[.!?])\s+/)) {
      const sentence = part.trim();
      if (sentence.length > 0) sentences.push(sentence);
    }
  }
  return sentences;
}

/**
 * Stage 3 gate: verifies citation syntax/existence against the retrieved
 * handles, sentence-level citation coverage, and (by default) lexical
 * entailment against the cited passage. An optional entailmentVerifier can
 * replace the lexical check with a model-based judgement.
 */
export async function verifyGrounding(
  draft: string,
  handles: readonly PassageHandle[],
  options: GroundingOptions = {}
): Promise<GroundingCheck> {
  const minOverlap = options.minEntailmentOverlap ?? 0.3;
  const handleMap = new Map(handles.map((h) => [h.handle, h]));
  const cited = new Set<string>();
  const invalid = new Set<string>();
  const uncitedClaims: string[] = [];
  const weakEntailment: WeakEntailment[] = [];
  const issues: GroundingIssue[] = [];

  const sentences = extractClaimSentences(draft);

  for (const sentence of sentences) {
    const matches = [...sentence.matchAll(HANDLE_REGEX)].map((m) => m[1]);
    if (matches.length === 0) {
      uncitedClaims.push(sentence);
      issues.push({
        type: "uncited_claim",
        detail: `Uncited statement: "${sentence.slice(0, 140)}"`,
      });
      continue;
    }

    let supported = true;
    for (const id of matches) {
      const passage = handleMap.get(id);
      if (!passage) {
        invalid.add(id);
        issues.push({
          type: "fabricated_citation",
          detail: `Citation [${id}] does not match any retrieved passage.`,
        });
        supported = false;
        continue;
      }
      cited.add(id);

      let isSupported: boolean;
      let overlap: number;
      if (options.entailmentVerifier) {
        isSupported = await options.entailmentVerifier(sentence, passage);
        overlap = isSupported ? 1 : 0;
      } else {
        overlap = lexicalOverlap(sentence, passage.excerpt);
        isSupported = overlap >= minOverlap;
      }
      if (!isSupported) {
        weakEntailment.push({ claim: sentence, handle: id, overlap });
        issues.push({
          type: "weak_entailment",
          detail: `Claim not clearly supported by [${id}]: "${sentence.slice(0, 140)}"`,
        });
        supported = false;
      }
    }
    void supported;
  }

  const passed =
    sentences.length > 0 &&
    invalid.size === 0 &&
    uncitedClaims.length === 0 &&
    weakEntailment.length === 0 &&
    cited.size > 0;

  if (sentences.length === 0) {
    issues.push({ type: "uncited_claim", detail: "Draft contained no substantive claims." });
  }

  return {
    passed,
    citedHandles: [...cited],
    invalidHandles: [...invalid],
    uncitedClaims,
    weakEntailment,
    issues,
  };
}
