import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ValidatedSourceRegistry } from "@vanta-prime/sources";
import {
  ABSTAIN_TEXT,
  RegulatoryPipeline,
  exportCitationsManifest,
  type LlmProvider,
  type LlmCompletionRequest,
} from "../index.js";

let dir: string;
let registry: ValidatedSourceRegistry;

const RETENTION_TEXT = `# Retention Standard

Records must be kept for seven years after the close of the fiscal year.

## Exceptions

Legal holds suspend destruction until the hold is released.
`;

function mockProvider(responses: string[]) {
  const calls: LlmCompletionRequest[] = [];
  let index = 0;
  const provider: LlmProvider = {
    id: "mock",
    async complete(req) {
      calls.push(req);
      const content = responses[Math.min(index, responses.length - 1)] ?? "";
      index++;
      return { content, toolCalls: [] };
    },
  };
  return { provider, calls };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-runtime-"));
  registry = new ValidatedSourceRegistry(path.join(dir, "sources.db"));
  registry.ingestText({
    id: "SRC-100",
    title: "SMF Retention Standard",
    text: RETENTION_TEXT,
    uri: "file:///corpus/retention.md",
    version: "2.1",
    approvedBy: "legal",
    approvedAt: "2026-03-01T00:00:00.000Z",
  });
});

afterEach(() => {
  registry.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makePipeline(responses: string[], extra: Partial<{ maxRepairLoops: number; minEntailmentOverlap: number }> = {}) {
  const { provider, calls } = mockProvider(responses);
  const pipeline = new RegulatoryPipeline({
    registry,
    provider,
    model: "mock-model",
    maxRepairLoops: extra.maxRepairLoops ?? 2,
    minEntailmentOverlap: extra.minEntailmentOverlap,
    now: () => new Date("2026-12-18T12:00:00.000Z"),
  });
  return { pipeline, calls };
}

describe("RegulatoryPipeline — 4-stage harness", () => {
  it("abstains without calling the model when the registry has no matching passage", async () => {
    const emptyRegistry = new ValidatedSourceRegistry(path.join(dir, "empty.db"));
    const { provider, calls } = mockProvider(["should never be used"]);
    const pipeline = new RegulatoryPipeline({
      registry: emptyRegistry,
      provider,
      model: "mock-model",
    });

    const result = await pipeline.run({ query: "What is our policy on spacecraft?" });
    expect(result.status).toBe("abstained");
    expect(result.output).toBe(ABSTAIN_TEXT);
    expect(result.attempts).toBe(0);
    expect(calls).toHaveLength(0);
    emptyRegistry.close();
  });

  it("abstains without calling the model for an out-of-corpus question", async () => {
    const { pipeline, calls } = makePipeline(["unused"]);
    const result = await pipeline.run({ query: "quantum chromodynamics lattice" });
    expect(result.status).toBe("abstained");
    expect(result.output).toBe(ABSTAIN_TEXT);
    expect(calls).toHaveLength(0);
  });

  it("returns a grounded answer at temperature 0 with manifest and SHA-256", async () => {
    const { pipeline, calls } = makePipeline([
      "Records must be kept for seven years after the close of the fiscal year [SRC-001].",
    ]);

    const result = await pipeline.run({ query: "How long are records kept?" });
    expect(result.status).toBe("answered");
    expect(result.attempts).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].temperature).toBe(0);

    // Prompt included the retrieved passage with its handle.
    expect(calls[0].messages[0].content).toContain("[SRC-001]");
    expect(calls[0].messages[0].content).toContain("SMF Retention Standard");

    expect(result.output).toContain("### Validated Sources & Citations");
    expect(result.output).toContain("SMF Retention Standard");
    expect(result.output).toContain("[SRC-001]");

    expect(result.manifest).toBeDefined();
    expect(result.manifest?.verification).toBe("passed");
    expect(result.manifest?.citations).toHaveLength(1);
    const entry = result.manifest!.citations[0];
    expect(entry.handle).toBe("SRC-001");
    expect(entry.sourceId).toBe("SRC-100");
    expect(entry.sha256).toHaveLength(64);
    expect(entry.retrievedAt).toBe("2026-12-18T12:00:00.000Z");
  });

  it("repairs an uncited draft on the second attempt", async () => {
    const { pipeline, calls } = makePipeline([
      "Records must be kept for seven years.",
      "Records must be kept for seven years after the close of the fiscal year [SRC-001].",
    ]);

    const result = await pipeline.run({ query: "How long are records kept?" });
    expect(result.status).toBe("answered");
    expect(result.attempts).toBe(2);
    expect(calls).toHaveLength(2);
    expect(calls[1].messages.at(-1)?.content).toContain("REPAIR REQUEST");
    expect(calls[1].messages.at(-1)?.content).toContain("uncited_claim");
  });

  it("repairs a fabricated citation handle on the second attempt", async () => {
    const { pipeline } = makePipeline([
      "Records must be kept for seven years [SRC-999].",
      "Records must be kept for seven years after the close of the fiscal year [SRC-001].",
    ]);

    const result = await pipeline.run({ query: "How long are records kept?" });
    expect(result.status).toBe("answered");
    expect(result.attempts).toBe(2);
    expect(result.check?.invalidHandles).toEqual([]);
  });

  it("repairs a weakly supported claim on the second attempt", async () => {
    const { pipeline } = makePipeline([
      "Penguins migrate south each winter [SRC-001].",
      "Records must be kept for seven years after the close of the fiscal year [SRC-001].",
    ]);

    const result = await pipeline.run({ query: "How long are records kept?" });
    expect(result.status).toBe("answered");
    expect(result.attempts).toBe(2);
  });

  it("blocks with VERIFICATION_FAILED after repair loops are exhausted", async () => {
    const { pipeline, calls } = makePipeline([
      "Records must be kept for seven years [SRC-999].",
    ]);

    const result = await pipeline.run({ query: "How long are records kept?" });
    expect(result.status).toBe("verification_failed");
    expect(result.attempts).toBe(3); // initial + 2 repair loops
    expect(calls).toHaveLength(3);
    expect(result.output).toContain("VERIFICATION_FAILED");
    expect(result.output).toContain("SRC-999");
    expect(result.manifest).toBeUndefined();
  });

  it("exports the citations manifest as <filename>.citations.json", async () => {
    const { pipeline } = makePipeline([
      "Records must be kept for seven years after the close of the fiscal year [SRC-001].",
    ]);
    const result = await pipeline.run({ query: "How long are records kept?" });
    expect(result.manifest).toBeDefined();

    const target = path.join(dir, "report.md");
    const manifestPath = exportCitationsManifest(target, result.manifest!);
    expect(manifestPath).toBe(`${target}.citations.json`);
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    expect(parsed.citations[0].sourceId).toBe("SRC-100");
    expect(parsed.citations[0].handle).toBe("SRC-001");
    expect(parsed.verification).toBe("passed");
  });

  it("honors a custom entailment verifier", async () => {
    const provider: LlmProvider = {
      id: "mock",
      async complete() {
        return { content: "Paraphrased claim [SRC-001].", toolCalls: [] };
      },
    };
    const verifier = vi.fn(async () => true);
    const pipeline = new RegulatoryPipeline({
      registry,
      provider,
      model: "mock-model",
      entailmentVerifier: verifier,
    });
    const result = await pipeline.run({ query: "How long are records kept?" });
    expect(result.status).toBe("answered");
    expect(verifier).toHaveBeenCalledTimes(1);
  });
});
