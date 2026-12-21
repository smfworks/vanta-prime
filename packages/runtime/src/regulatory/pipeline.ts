import fs from "node:fs";
import type { ValidatedSourceRegistry } from "@vanta-prime/sources";
import type { ChatMessage, LlmProvider } from "../types.js";
import {
  assignHandles,
  verifyGrounding,
  type GroundingCheck,
  type PassageHandle,
} from "./grounding.js";

export const ABSTAIN_TEXT =
  "Regulatory Mode Active: No validated sources in the approved registry contain sufficient evidence to answer this request.";

export interface CitationsManifestEntry {
  handle: string;
  sourceId: string;
  title: string;
  uri: string;
  version: string;
  location: string;
  sha256: string;
  chunkSha256: string;
  retrievedAt: string;
}

export interface CitationsManifest {
  query: string;
  generatedAt: string;
  regulatoryMode: true;
  verification: "passed";
  attempts: number;
  citations: CitationsManifestEntry[];
}

export interface RegulatoryPipelineConfig {
  registry: ValidatedSourceRegistry;
  provider: LlmProvider;
  model: string;
  /** Number of verification-failure repair prompts before blocking. Default 2. */
  maxRepairLoops?: number;
  /** Maximum retrieved passages to place in context. Default 5. */
  retrievalLimit?: number;
  /** Minimum bm25 relevance score. Default 0. */
  minScore?: number;
  /** Minimum lexical entailment overlap (0-1). Default 0.3. */
  minEntailmentOverlap?: number;
  entailmentVerifier?: (claim: string, passage: PassageHandle) => Promise<boolean>;
  maxTokens?: number;
  now?: () => Date;
}

export interface RegulatoryPipelineResult {
  status: "answered" | "abstained" | "verification_failed";
  output: string;
  attempts: number;
  handles: PassageHandle[];
  check?: GroundingCheck;
  manifest?: CitationsManifest;
}

function escapeTableCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
}

export function buildManifestBlock(entries: readonly CitationsManifestEntry[]): string {
  const rows = entries.map(
    (e) =>
      `| [${e.handle}] | ${escapeTableCell(e.title)} (${escapeTableCell(e.sourceId)}) | ${escapeTableCell(e.location)} | ${escapeTableCell(e.version)} | \`${e.sha256}\` | ${escapeTableCell(e.retrievedAt)} |`
  );
  return [
    "",
    "---",
    "",
    "### Validated Sources & Citations",
    "",
    "| Handle | Title | Location | Version | SHA-256 | Retrieved |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

/**
 * Writes the structured citation manifest next to a generated document as
 * `<filename>.citations.json` and returns the manifest path.
 */
export function exportCitationsManifest(
  targetPath: string,
  manifest: CitationsManifest
): string {
  const manifestPath = `${targetPath}.citations.json`;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifestPath;
}

function passagesBlock(handles: readonly PassageHandle[]): string {
  return handles
    .map(
      (h) =>
        `[${h.handle}] source=${h.sourceId} title="${h.title}" version=${h.version} location=${h.location}\n${h.excerpt}`
    )
    .join("\n\n");
}

const SYSTEM_RULES = `You are operating in REGULATORY MODE for SMF Works.
Rules:
1. Use ONLY the validated passages provided below. Do not rely on outside knowledge.
2. Every substantive sentence must carry one or more citation handles, written exactly as shown (for example [SRC-001]).
3. Cite only a handle whose passage directly supports that sentence. Never invent a handle.
4. If the passages do not answer the question, reply with exactly: "${ABSTAIN_TEXT}"
5. Do not add your own references section; the runtime appends the citation manifest.`;

/**
 * Four-stage Regulatory Mode pipeline (spec §4.3):
 *  1. constrained retrieval from the Validated Source Registry (no web, no unverified memory)
 *  2. grounded generation at temperature 0 with strict handle citations
 *  3. deterministic citation + coverage + entailment verification gate with repair loops
 *  4. citation manifest appended to the answer and exported as JSON
 */
export class RegulatoryPipeline {
  private readonly maxRepairLoops: number;
  private readonly retrievalLimit: number;
  private readonly minScore: number;
  private readonly now: () => Date;

  constructor(private readonly cfg: RegulatoryPipelineConfig) {
    this.maxRepairLoops = cfg.maxRepairLoops ?? 2;
    this.retrievalLimit = cfg.retrievalLimit ?? 5;
    this.minScore = cfg.minScore ?? 0;
    this.now = cfg.now ?? (() => new Date());
  }

  async run(params: {
    query: string;
    context?: string;
    history?: ChatMessage[];
    signal?: AbortSignal;
    onTextDelta?: (delta: string) => void;
  }): Promise<RegulatoryPipelineResult> {
    const retrievedAt = this.now().toISOString();

    // Stage 1 — constrained retrieval, isolated to the validated registry.
    const chunks = this.cfg.registry.search(params.query, {
      limit: this.retrievalLimit,
      minScore: this.minScore,
    });
    if (chunks.length === 0) {
      return {
        status: "abstained",
        output: ABSTAIN_TEXT,
        attempts: 0,
        handles: [],
      };
    }

    const handles = assignHandles(chunks, retrievedAt);
    const handleList = handles.map((h) => `[${h.handle}]`).join(", ");

    const systemPrompt = [
      SYSTEM_RULES,
      params.context ? `Additional context (not evidence):\n${params.context}` : "",
      `Validated passages:\n\n${passagesBlock(handles)}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const history = (params.history ?? []).filter(
      (message) => message.role === "user" || message.role === "assistant"
    );
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...history,
      { role: "user", content: params.query },
    ];

    let lastCheck: GroundingCheck | undefined;
    let lastDraft = "";
    let attempts = 0;

    for (let attempt = 0; attempt <= this.maxRepairLoops; attempt++) {
      if (params.signal?.aborted) {
        const err = new Error("This operation was aborted");
        err.name = "AbortError";
        throw err;
      }
      attempts = attempt + 1;
      const response = await this.cfg.provider.complete({
        model: this.cfg.model,
        messages,
        temperature: 0,
        maxTokens: this.cfg.maxTokens ?? 1024,
        signal: params.signal,
        onTextDelta: params.onTextDelta,
      });
      const draft = response.content ?? "";
      lastDraft = draft;

      // Stage 3 — deterministic verification gate.
      const check = await verifyGrounding(draft, handles, {
        minEntailmentOverlap: this.cfg.minEntailmentOverlap,
        entailmentVerifier: this.cfg.entailmentVerifier,
      });
      lastCheck = check;

      if (check.passed) {
        // Stage 4 — manifest and document packaging.
        const citedHandles = new Set(check.citedHandles);
        const entries: CitationsManifestEntry[] = handles
          .filter((h) => citedHandles.has(h.handle))
          .map((h) => ({
            handle: h.handle,
            sourceId: h.sourceId,
            title: h.title,
            uri: h.uri,
            version: h.version,
            location: h.location,
            sha256: h.sha256,
            chunkSha256: h.chunkSha256,
            retrievedAt: h.retrievedAt,
          }));
        const manifest: CitationsManifest = {
          query: params.query,
          generatedAt: this.now().toISOString(),
          regulatoryMode: true,
          verification: "passed",
          attempts,
          citations: entries,
        };
        return {
          status: "answered",
          output: `${draft.trim()}\n${buildManifestBlock(entries)}`,
          attempts,
          handles,
          check,
          manifest,
        };
      }

      if (attempt < this.maxRepairLoops) {
        const issueLines = check.issues.map((i) => `- ${i.type}: ${i.detail}`).join("\n");
        messages.push({ role: "assistant", content: draft });
        messages.push({
          role: "user",
          content: [
            "REPAIR REQUEST: your draft failed citation verification.",
            issueLines,
            `Allowed handles: ${handleList}.`,
            "Rewrite the answer so every substantive sentence cites a supporting handle. Remove anything the passages do not support. Do not invent handles and do not add a references section.",
          ].join("\n\n"),
        });
      }
    }

    const issues = lastCheck?.issues ?? [];
    const diagnostic = [
      "VERIFICATION_FAILED: Regulatory Mode could not verify a grounded answer.",
      ...issues.map((i) => `- ${i.type}: ${i.detail}`),
      `Attempts: ${attempts}.`,
      lastDraft.trim().length > 0 ? "" : "The model returned an empty draft.",
    ]
      .filter(Boolean)
      .join("\n");

    return {
      status: "verification_failed",
      output: diagnostic,
      attempts,
      handles,
      check: lastCheck,
    };
  }
}
