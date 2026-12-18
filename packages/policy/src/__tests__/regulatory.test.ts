import { describe, expect, it } from "vitest";
import { verifyRegulatoryOutput, type ValidatedSource } from "../index.js";

const APPROVED_SOURCES: ValidatedSource[] = [
  {
    id: "SRC-001",
    title: "NIST SP 800-53 Rev. 5 — Access Control",
    uri: "https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final",
    approvedBy: "compliance-lead",
    approvedAt: "2026-01-15T12:00:00.000Z",
  },
  {
    id: "SRC-002",
    title: "SMF Works Internal Security Policy v2.1",
    uri: "file:///corpus/smf-sec-policy-v2.1.pdf",
    approvedBy: "ciso",
    approvedAt: "2026-02-01T09:30:00.000Z",
  },
];

describe("Regulatory Mode citation blocker (verifyRegulatoryOutput)", () => {
  it("fails closed with REGULATORY_HOLD when zero validated sources are registered", () => {
    const result = verifyRegulatoryOutput(
      "All endpoints must enforce TLS 1.3 [SRC-001].",
      [],
      true
    );
    expect(result.passed).toBe(false);
    expect(result.formattedOutput).toContain("REGULATORY_HOLD");
  });

  it("blocks output containing uncited substantive statements", () => {
    const draft = [
      "## Access Control Summary",
      "Least privilege must be enforced across all accounts [SRC-001].",
      "Passwords should be rotated every 30 days.",
    ].join("\n");
    const result = verifyRegulatoryOutput(draft, APPROVED_SOURCES);
    expect(result.passed).toBe(false);
    expect(result.uncitedLines).toEqual([
      "Passwords should be rotated every 30 days.",
    ]);
    expect(result.formattedOutput).toContain("REGULATORY_VERIFICATION_FAILED");
    expect(result.formattedOutput).toContain("Uncited statements detected (1)");
  });

  it("blocks output containing fabricated or unregistered citation IDs", () => {
    const draft =
      "Audit logs must be retained for 7 years [SRC-001] and encrypted with AES-256 [SRC-999].";
    const result = verifyRegulatoryOutput(draft, APPROVED_SOURCES);
    expect(result.passed).toBe(false);
    expect(result.citedSourceIds).toEqual(["SRC-001"]);
    expect(result.invalidSourceIds).toEqual(["SRC-999"]);
    expect(result.formattedOutput).toContain("Invalid citation IDs detected: SRC-999");
  });

  it("passes grounded output, ignores headings/dividers, and appends Validated Sources", () => {
    const draft = [
      "## Compliance Findings",
      "---",
      "Least privilege is mandatory for privileged accounts [SRC-001].",
      "All capability selectors default to OFF until operator approval [SRC-002].",
    ].join("\n");
    const result = verifyRegulatoryOutput(draft, APPROVED_SOURCES);
    expect(result.passed).toBe(true);
    expect(result.citedSourceIds).toEqual(["SRC-001", "SRC-002"]);
    expect(result.formattedOutput).toContain("### Validated Sources");
    expect(result.formattedOutput).toContain("**[SRC-001]** NIST SP 800-53 Rev. 5");
    expect(result.formattedOutput).toContain(
      "**[SRC-002]** SMF Works Internal Security Policy v2.1"
    );
  });

  it("does not pass empty output even when sources exist", () => {
    const result = verifyRegulatoryOutput("", APPROVED_SOURCES);
    expect(result.passed).toBe(false);
  });
});
