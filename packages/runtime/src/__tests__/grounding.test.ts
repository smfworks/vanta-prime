import { describe, expect, it } from "vitest";
import {
  assignHandles,
  extractClaimSentences,
  verifyGrounding,
} from "../regulatory/grounding.js";
import type { RetrievedChunk } from "@vanta-prime/sources";

const CHUNK: RetrievedChunk = {
  chunkId: 1,
  sourceId: "SRC-100",
  chunkIndex: 0,
  location: "section: Retention Standard (lines 1-4)",
  text: "Records must be kept for seven years after the close of the fiscal year.",
  sha256: "chunk-hash",
  title: "SMF Retention Standard",
  version: "2.1",
  uri: "file:///corpus/retention.md",
  sourceSha256: "source-hash",
  score: 1.2,
};

const handles = assignHandles([CHUNK], "2026-12-18T00:00:00.000Z");

describe("claim extraction", () => {
  it("skips headings, rules and fenced code blocks", () => {
    const draft = [
      "# Findings",
      "---",
      "Records are kept for seven years [SRC-001].",
      "```",
      "not a claim",
      "```",
      "| --- | --- |",
    ].join("\n");
    expect(extractClaimSentences(draft)).toEqual([
      "Records are kept for seven years [SRC-001].",
    ]);
  });

  it("splits multi-sentence lines", () => {
    expect(extractClaimSentences("First claim [SRC-001]. Second claim [SRC-001].")).toEqual([
      "First claim [SRC-001].",
      "Second claim [SRC-001].",
    ]);
  });
});

describe("verifyGrounding", () => {
  it("passes a sentence directly supported by its cited passage", async () => {
    const result = await verifyGrounding(
      "Records must be kept for seven years after the close of the fiscal year [SRC-001].",
      handles
    );
    expect(result.passed).toBe(true);
    expect(result.citedHandles).toEqual(["SRC-001"]);
    expect(result.invalidHandles).toEqual([]);
    expect(result.uncitedClaims).toEqual([]);
    expect(result.weakEntailment).toEqual([]);
  });

  it("flags uncited statements", async () => {
    const result = await verifyGrounding(
      "Records are kept for seven years [SRC-001].\nPasswords rotate every 30 days.",
      handles
    );
    expect(result.passed).toBe(false);
    expect(result.uncitedClaims).toEqual(["Passwords rotate every 30 days."]);
  });

  it("flags fabricated citation handles", async () => {
    const result = await verifyGrounding(
      "Records must be kept for seven years [SRC-999].",
      handles
    );
    expect(result.passed).toBe(false);
    expect(result.invalidHandles).toEqual(["SRC-999"]);
  });

  it("flags weak entailment when the claim shares no evidence with the passage", async () => {
    const result = await verifyGrounding(
      "Penguins migrate south each winter [SRC-001].",
      handles
    );
    expect(result.passed).toBe(false);
    expect(result.weakEntailment).toHaveLength(1);
    expect(result.weakEntailment[0].handle).toBe("SRC-001");
  });

  it("fails closed when the draft has no substantive claims", async () => {
    const result = await verifyGrounding("# Only a heading", handles);
    expect(result.passed).toBe(false);
  });

  it("supports a model-based entailment verifier hook", async () => {
    const result = await verifyGrounding(
      "Totally paraphrased claim [SRC-001].",
      handles,
      { entailmentVerifier: async () => true }
    );
    expect(result.passed).toBe(true);
  });
});
