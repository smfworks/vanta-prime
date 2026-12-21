import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import { ArtifactStore } from "../store.js";
import { TINY_PNG } from "../mime.js";

let workspace: string;
let audit: AuditLog;
let store: ArtifactStore;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-media-"));
  audit = new AuditLog(path.join(workspace, "audit.sqlite"));
  store = new ArtifactStore({ workspaceRoot: workspace, audit });
});

afterEach(() => {
  audit.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("ArtifactStore provenance sidecars", () => {
  it("writes an artifact, sidecar, and ARTIFACT_CREATED audit binding", () => {
    const record = store.write({
      bytes: TINY_PNG,
      mimeType: "image/png",
      kind: "image",
      providerId: "mock-media",
      model: "mock-image",
      prompt: "a small square",
      sessionId: "sess-1",
      agentId: "tester",
    });

    expect(record.artifactId).toMatch(/^art_[a-f0-9]{16}$/);
    expect(fs.existsSync(record.path)).toBe(true);
    expect(fs.existsSync(record.sidecarPath)).toBe(true);
    expect(record.provenance.artifactSha256).toBe(record.artifactSha256);
    expect(record.provenance.sidecarSha256).toBe(record.sidecarSha256);
    expect(record.provenance.auditSeq).toBeGreaterThan(0);
    expect(record.provenance.auditEntryHash).toMatch(/^[a-f0-9]{64}$/);

    const created = audit.listAll().find((entry) => entry.code === "ARTIFACT_CREATED");
    expect(created).toBeDefined();
    expect(created?.reason).toContain(record.artifactSha256);
    expect(created?.reason).toContain(record.sidecarSha256);
    expect(audit.verifyChain().ok).toBe(true);

    const verified = store.verifyArtifact(record.artifactId);
    expect(verified.ok).toBe(true);
    expect(store.list()).toHaveLength(1);
    expect(store.get(record.artifactId)?.artifactSha256).toBe(record.artifactSha256);
  });

  it("fails closed when artifact bytes are tampered with", () => {
    const record = store.write({
      bytes: TINY_PNG,
      mimeType: "image/png",
      kind: "image",
      providerId: "mock-media",
      model: "mock-image",
      prompt: "tamper-bytes",
    });
    fs.writeFileSync(record.path, Buffer.concat([TINY_PNG, Buffer.from("x")]));
    const verified = store.verifyArtifact(record.artifactId);
    expect(verified.ok).toBe(false);
    expect(verified.reason).toMatch(/ARTIFACT_VERIFY_FAILED/);
  });

  it("fails closed when the provenance sidecar is tampered with", () => {
    const record = store.write({
      bytes: TINY_PNG,
      mimeType: "image/png",
      kind: "image",
      providerId: "mock-media",
      model: "mock-image",
      prompt: "tamper-sidecar",
    });
    const sidecar = JSON.parse(fs.readFileSync(record.sidecarPath, "utf8")) as {
      model: string;
    };
    sidecar.model = "tampered-model";
    fs.writeFileSync(record.sidecarPath, `${JSON.stringify(sidecar)}\n`);
    const verified = store.verifyArtifact(record.artifactId);
    expect(verified.ok).toBe(false);
    expect(verified.reason).toMatch(/ARTIFACT_VERIFY_FAILED/);
  });

  it("fails closed when the sidecar or artifact file is missing", () => {
    const record = store.write({
      bytes: TINY_PNG,
      mimeType: "image/png",
      kind: "image",
      providerId: "mock-media",
      model: "mock-image",
      prompt: "missing-file",
    });
    fs.unlinkSync(record.sidecarPath);
    expect(store.verifyArtifact(record.artifactId).ok).toBe(false);

    const second = store.write({
      bytes: Buffer.concat([TINY_PNG, Buffer.from("2")]),
      mimeType: "image/png",
      kind: "image",
      providerId: "mock-media",
      model: "mock-image",
      prompt: "missing-artifact",
    });
    fs.unlinkSync(second.path);
    expect(store.verifyArtifact(second.artifactId).ok).toBe(false);
  });
});
