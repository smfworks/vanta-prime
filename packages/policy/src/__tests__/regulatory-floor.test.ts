import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { effectiveRegulatory } from "../settings.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

describe("effectiveRegulatory", () => {
  it("lets a job tighten but never weaken the global floor", () => {
    expect(
      effectiveRegulatory(
        {
          enabled: true,
          requireStrictCitations: true,
          failClosedOnNoSources: true,
          validatedSources: [],
        },
        false
      ).enabled
    ).toBe(true);
    expect(
      effectiveRegulatory(
        {
          enabled: false,
          requireStrictCitations: true,
          failClosedOnNoSources: true,
          validatedSources: [],
        },
        true
      ).enabled
    ).toBe(true);
  });

  it("does not override regulatory.enabled from a job flag outside effectiveRegulatory", () => {
    const gateway = fs.readFileSync(
      path.join(repoRoot, "packages/gateway/src/server.ts"),
      "utf8"
    );
    expect(gateway).not.toMatch(/regulatory:\s*\{\s*\.\.\.[^}]*enabled:\s*job\.regulatoryMode/);
    expect(gateway).toContain("effectiveRegulatory(settings.regulatory, job.regulatoryMode)");
  });
});
