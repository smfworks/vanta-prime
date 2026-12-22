import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  INDEX_DIGEST_MISMATCH,
  INDEX_KEY_REVOKED,
  INDEX_SIGNATURE_INVALID,
  INDEX_UNTRUSTED_KEY,
  INDEX_VERIFY_OK,
  IndexTrustStore,
  generateIndexKeyPair,
  signIndex,
  verifySignedIndex,
  type SignedIndexPayload,
} from "../index.js";

let dir: string;
let audit: AuditLog;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-index-"));
  audit = new AuditLog(path.join(dir, "audit.sqlite"));
});

afterEach(() => {
  audit.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function samplePayload(sha256: string): SignedIndexPayload {
  return {
    version: 1,
    indexId: "skills-main",
    publishedAt: "2026-12-22T00:00:00.000Z",
    entries: [
      {
        id: "release-notes",
        kind: "skill",
        version: "1.0.0",
        sha256,
        declaredCapabilities: ["filesystem.readWorkspace"],
        relativePath: "release-notes",
        metadata: { channel: "stable" },
      },
    ],
  };
}

describe("signed skill/plugin index", () => {
  it("signs and verifies with a trusted Ed25519 key and records AuditLog", () => {
    const pair = generateIndexKeyPair("ops-1");
    const store = new IndexTrustStore({
      storePath: path.join(dir, "index-trust.json"),
      audit,
    });
    store.addKey(pair.keyId, pair.publicKeyPem);

    const artifactPath = path.join(dir, "artifact.txt");
    fs.writeFileSync(artifactPath, "release notes body\n");
    const digest = fileDigest(artifactPath);
    const envelope = signIndex(samplePayload(digest), pair.keyId, pair.privateKeyPem);
    const result = verifySignedIndex(envelope, store, {
      requireSigned: true,
      artifacts: [{ id: "release-notes", path: artifactPath }],
      audit,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.code).toBe(INDEX_VERIFY_OK);
      expect(result.keyId).toBe("ops-1");
    }
    const codes = audit.listAll().map((entry) => entry.code);
    expect(codes).toContain("INDEX_KEY_ADDED");
    expect(codes).toContain(INDEX_VERIFY_OK);
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("fails closed on tampered payload, wrong signature, unknown key, revoked key, and digest mismatch", () => {
    const pair = generateIndexKeyPair("ops-1");
    const other = generateIndexKeyPair("ops-2");
    const store = new IndexTrustStore({
      storePath: path.join(dir, "index-trust.json"),
      audit,
    });
    store.addKey(pair.keyId, pair.publicKeyPem);

    const artifactPath = path.join(dir, "artifact.txt");
    fs.writeFileSync(artifactPath, "canonical artifact\n");
    const digest = fileDigest(artifactPath);
    const envelope = signIndex(samplePayload(digest), pair.keyId, pair.privateKeyPem);

    const tampered = {
      ...envelope,
      payload: { ...envelope.payload, indexId: "tampered" },
    };
    const tamperedResult = verifySignedIndex(tampered, store, {
      requireSigned: true,
      audit,
    });
    expect(tamperedResult).toMatchObject({
      ok: false,
      code: INDEX_SIGNATURE_INVALID,
    });

    const wrongSig = verifySignedIndex(
      { ...envelope, signature: other.publicKeyPem.slice(0, 88) },
      store,
      { requireSigned: true, audit }
    );
    expect(wrongSig.ok).toBe(false);
    if (!wrongSig.ok) expect(wrongSig.code).toBe(INDEX_SIGNATURE_INVALID);

    const unknown = verifySignedIndex(
      { ...envelope, keyId: "missing-key" },
      store,
      { requireSigned: true, audit }
    );
    expect(unknown).toMatchObject({ ok: false, code: INDEX_UNTRUSTED_KEY });

    store.revokeKey(pair.keyId);
    const revoked = verifySignedIndex(envelope, store, {
      requireSigned: true,
      audit,
    });
    expect(revoked).toMatchObject({ ok: false, code: INDEX_KEY_REVOKED });

    const store2 = new IndexTrustStore({
      storePath: path.join(dir, "index-trust-2.json"),
      audit,
    });
    store2.addKey(pair.keyId, pair.publicKeyPem);
    fs.writeFileSync(artifactPath, "tampered artifact\n");
    const mismatch = verifySignedIndex(envelope, store2, {
      requireSigned: true,
      artifacts: [{ id: "release-notes", path: artifactPath }],
      audit,
    });
    expect(mismatch).toMatchObject({ ok: false, code: INDEX_DIGEST_MISMATCH });

    const codes = audit.listAll().map((entry) => entry.code);
    expect(codes).toContain(INDEX_SIGNATURE_INVALID);
    expect(codes).toContain(INDEX_UNTRUSTED_KEY);
    expect(codes).toContain(INDEX_KEY_REVOKED);
    expect(codes).toContain(INDEX_DIGEST_MISMATCH);
    expect(audit.verifyChain().ok).toBe(true);
  });
});

function fileDigest(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}
