import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AuditLog } from "@vanta-prime/policy";
import { z } from "zod";
import {
  assertCanonicalPrototypeKeys,
  canonicalJson,
} from "./canonical.js";

export const SIGNED_INDEX_DOMAIN = "vanta-prime/signed-index/v1\n";

const verifiedIndexBrand: unique symbol = Symbol("VerifiedIndexEntry");

export const INDEX_UNTRUSTED_KEY = "INDEX_UNTRUSTED_KEY";
export const INDEX_KEY_REVOKED = "INDEX_KEY_REVOKED";
export const INDEX_SIGNATURE_INVALID = "INDEX_SIGNATURE_INVALID";
export const INDEX_DIGEST_MISMATCH = "INDEX_DIGEST_MISMATCH";
export const INDEX_PAYLOAD_INVALID = "INDEX_PAYLOAD_INVALID";
export const INDEX_KEY_ADDED = "INDEX_KEY_ADDED";
export const INDEX_KEY_REVOKED_OK = "INDEX_KEY_REVOKED_OK";
export const INDEX_VERIFY_OK = "INDEX_VERIFY_OK";

export const INDEX_ENTRY_KINDS = ["skill", "plugin"] as const;
export type IndexEntryKind = (typeof INDEX_ENTRY_KINDS)[number];

const SHA256_HEX = /^[a-f0-9]{64}$/i;
const KEY_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TRUST_STORE_MODE = 0o600;
const TRUST_DIR_MODE = 0o700;

export const SignedIndexEntrySchema = z
  .object({
    id: z.string().min(1).max(128),
    kind: z.enum(INDEX_ENTRY_KINDS),
    version: z.string().min(1).max(64),
    sha256: z.string().regex(SHA256_HEX, "sha256 must be a 64-character hex digest"),
    declaredCapabilities: z.array(z.string().min(1)).default([]),
    sourceUrl: z.string().min(1).max(2048).optional(),
    relativePath: z.string().min(1).max(1024).optional(),
    metadata: z.record(z.unknown()).default({}),
  })
  .strict()
  .refine((entry) => Boolean(entry.sourceUrl || entry.relativePath), {
    message: "Each index entry must include sourceUrl or relativePath.",
  });

export type SignedIndexEntry = z.infer<typeof SignedIndexEntrySchema>;

export const SignedIndexPayloadSchema = z
  .object({
    version: z.union([z.string().min(1), z.number().int().positive()]),
    indexId: z.string().min(1).max(128),
    publishedAt: z.string().min(1),
    entries: z.array(SignedIndexEntrySchema),
  })
  .strict();

export type SignedIndexPayload = z.infer<typeof SignedIndexPayloadSchema>;

export const SignedIndexEnvelopeSchema = z
  .object({
    payload: SignedIndexPayloadSchema,
    keyId: z.string().min(1).max(128),
    signature: z.string().min(1),
  })
  .strict();

export type SignedIndexEnvelope = z.infer<typeof SignedIndexEnvelopeSchema>;

export interface TrustedIndexKey {
  keyId: string;
  publicKeyPem: string;
  addedAt: string;
  revoked: boolean;
  revokedAt?: string;
}

export interface IndexTrustStoreOptions {
  storePath: string;
  audit?: Pick<AuditLog, "append">;
  sessionId?: string;
  agentId?: string;
}

export interface IndexArtifactInput {
  id: string;
  sha256?: string;
  path?: string;
  content?: string | Buffer;
}

export interface VerifySignedIndexOptions {
  requireSigned?: boolean;
  artifacts?: IndexArtifactInput[];
  artifactRoot?: string;
  audit?: Pick<AuditLog, "append">;
  sessionId?: string;
  agentId?: string;
}

export type VerifiedIndexEntry = SignedIndexEntry & {
  readonly [verifiedIndexBrand]: true;
  readonly indexId: string;
  readonly keyId: string;
};

export interface VerifySignedIndexSuccess {
  ok: true;
  code: typeof INDEX_VERIFY_OK;
  payload: SignedIndexPayload;
  keyId: string;
  verifiedEntries: VerifiedIndexEntry[];
}

function brandVerifiedEntries(
  payload: SignedIndexPayload,
  keyId: string
): VerifiedIndexEntry[] {
  return payload.entries.map((entry) => {
    const verified = {
      ...entry,
      indexId: payload.indexId,
      keyId,
    } as VerifiedIndexEntry;
    Object.defineProperty(verified, verifiedIndexBrand, {
      value: true,
      enumerable: false,
    });
    return verified;
  });
}

export function isVerifiedIndexEntry(value: unknown): value is VerifiedIndexEntry {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as VerifiedIndexEntry)[verifiedIndexBrand] === true
  );
}

export interface VerifySignedIndexFailure {
  ok: false;
  code: string;
  reason: string;
}

export type VerifySignedIndexResult =
  | VerifySignedIndexSuccess
  | VerifySignedIndexFailure;

export interface GeneratedIndexKeyPair {
  keyId: string;
  publicKeyPem: string;
  privateKeyPem: string;
}

interface TrustStoreFile {
  version: 1;
  keys: TrustedIndexKey[];
}

function isKeyId(value: string): boolean {
  return KEY_ID_REGEX.test(value);
}

function normalizePem(pem: string): string {
  return pem.replace(/\r\n/g, "\n").trim() + "\n";
}

function assertPublicKeyPem(pem: string): string {
  const normalized = normalizePem(pem);
  try {
    const key = crypto.createPublicKey(normalized);
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error("Public key must be Ed25519.");
    }
  } catch (err: unknown) {
    throw new Error(
      err instanceof Error ? err.message : "Public key PEM is invalid."
    );
  }
  return normalized;
}

function assertPrivateKeyPem(pem: string): crypto.KeyObject {
  const key = crypto.createPrivateKey(normalizePem(pem));
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("Private key must be Ed25519.");
  }
  return key;
}

function sha256Hex(bytes: Buffer | string): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function sha256File(filePath: string): string {
  return sha256Hex(fs.readFileSync(filePath));
}

function sha256Directory(dirPath: string): string {
  const hash = crypto.createHash("sha256");
  const files: string[] = [];
  const walk = (current: string): void => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        const real = fs.realpathSync(full);
        const stats = fs.statSync(real);
        if (stats.isDirectory()) walk(real);
        else if (stats.isFile()) files.push(real);
        continue;
      }
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  walk(dirPath);
  files.sort((a, b) => a.localeCompare(b));
  for (const file of files) {
    const relative = path.relative(dirPath, file).split(path.sep).join("/");
    hash.update(relative);
    hash.update("\0");
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function digestArtifact(artifact: IndexArtifactInput, artifactRoot?: string): string {
  if (artifact.sha256 && SHA256_HEX.test(artifact.sha256) && !artifact.path && artifact.content === undefined) {
    return artifact.sha256.toLowerCase();
  }
  if (artifact.content !== undefined) {
    return sha256Hex(artifact.content);
  }
  if (!artifact.path) {
    throw new Error(`Artifact '${artifact.id}' is missing a path, content, or sha256.`);
  }
  const resolved = artifactRoot
    ? path.resolve(artifactRoot, artifact.path)
    : path.resolve(artifact.path);
  const stats = fs.statSync(resolved);
  if (stats.isDirectory()) return sha256Directory(resolved);
  if (!stats.isFile()) {
    throw new Error(`Artifact '${artifact.id}' is not a file or directory.`);
  }
  return sha256File(resolved);
}

function auditIndex(
  audit: Pick<AuditLog, "append"> | undefined,
  input: {
    sessionId?: string;
    agentId?: string;
    toolName: string;
    outcome: "allow" | "block";
    code: string;
    reason: string;
    evidenceSha256?: string;
  }
): void {
  audit?.append({
    sessionId: input.sessionId ?? "index",
    agentId: input.agentId ?? "operator",
    toolName: input.toolName,
    hookId: "signed-index",
    outcome: input.outcome,
    code: input.code,
    reason: input.reason,
    evidenceSha256: input.evidenceSha256,
  });
}

export function generateIndexKeyPair(keyId: string): GeneratedIndexKeyPair {
  if (!isKeyId(keyId)) {
    throw new Error("keyId must be a safe identifier.");
  }
  const pair = crypto.generateKeyPairSync("ed25519");
  return {
    keyId,
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

export function parseSignedIndexPayload(value: unknown): SignedIndexPayload {
  return SignedIndexPayloadSchema.parse(value);
}

export function parseSignedIndexEnvelope(value: unknown): SignedIndexEnvelope {
  return SignedIndexEnvelopeSchema.parse(value);
}

export function canonicalIndexPayload(payload: SignedIndexPayload): string {
  assertCanonicalPrototypeKeys(payload);
  return canonicalJson(SignedIndexPayloadSchema.parse(payload));
}

function signedIndexBytes(payload: SignedIndexPayload): Buffer {
  return Buffer.from(`${SIGNED_INDEX_DOMAIN}${canonicalIndexPayload(payload)}`, "utf8");
}

/**
 * Produce a verifiable signed index envelope. The Ed25519 signature covers
 * the canonical JSON encoding of the payload only.
 */
export function signIndex(
  payload: SignedIndexPayload,
  keyId: string,
  privateKeyPem: string
): SignedIndexEnvelope {
  if (!isKeyId(keyId)) {
    throw new Error("keyId must be a safe identifier.");
  }
  assertCanonicalPrototypeKeys(payload);
  const parsed = SignedIndexPayloadSchema.parse(payload);
  const privateKey = assertPrivateKeyPem(privateKeyPem);
  const bytes = signedIndexBytes(parsed);
  const signature = crypto.sign(null, bytes, privateKey).toString("base64");
  return { payload: parsed, keyId, signature };
}

function decodeSignature(signature: string): Buffer | null {
  try {
    const decoded = Buffer.from(signature, "base64");
    if (decoded.length === 0) return null;
    if (decoded.toString("base64") !== signature.replace(/\s+/g, "")) {
      // Accept standard padded base64; reject obviously truncated values.
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function verifyPayloadSignature(
  payload: SignedIndexPayload,
  signature: string,
  publicKeyPem: string
): boolean {
  const decoded = decodeSignature(signature);
  if (!decoded) return false;
  try {
    const publicKey = crypto.createPublicKey(normalizePem(publicKeyPem));
    const bytes = signedIndexBytes(payload);
    return crypto.verify(null, bytes, publicKey, decoded);
  } catch {
    return false;
  }
}

function failVerify(
  options: VerifySignedIndexOptions,
  code: string,
  reason: string
): VerifySignedIndexFailure {
  auditIndex(options.audit, {
    sessionId: options.sessionId,
    agentId: options.agentId,
    toolName: "index.verify",
    outcome: "block",
    code,
    reason,
  });
  return { ok: false, code, reason };
}

function checkArtifactDigests(
  payload: SignedIndexPayload,
  options: VerifySignedIndexOptions
): VerifySignedIndexFailure | null {
  if (!options.artifacts || options.artifacts.length === 0) return null;
  const byId = new Map(options.artifacts.map((artifact) => [artifact.id, artifact]));
  for (const entry of payload.entries) {
    const artifact = byId.get(entry.id);
    if (!artifact) {
      return failVerify(
        options,
        INDEX_DIGEST_MISMATCH,
        `Missing artifact digest for index entry '${entry.id}'.`
      );
    }
    let actual: string;
    try {
      actual = digestArtifact(artifact, options.artifactRoot).toLowerCase();
    } catch (err: unknown) {
      return failVerify(
        options,
        INDEX_DIGEST_MISMATCH,
        err instanceof Error
          ? err.message
          : `Unable to hash artifact for '${entry.id}'.`
      );
    }
    if (actual !== entry.sha256.toLowerCase()) {
      return failVerify(
        options,
        INDEX_DIGEST_MISMATCH,
        `SHA-256 mismatch for '${entry.id}': expected ${entry.sha256.toLowerCase()}, got ${actual}.`
      );
    }
  }
  return null;
}

/**
 * Verify a signed skill/plugin index. When `requireSigned` is true, or when
 * the envelope carries a signature, verification fails closed on unknown
 * keys, revoked keys, invalid signatures, and artifact digest mismatches.
 */
export function verifySignedIndex(
  envelope: unknown,
  trustStore: IndexTrustStore,
  options: VerifySignedIndexOptions = {}
): VerifySignedIndexResult {
  const requireSigned = options.requireSigned !== false;
  try {
    assertCanonicalPrototypeKeys(envelope);
  } catch (err: unknown) {
    return failVerify(
      options,
      INDEX_PAYLOAD_INVALID,
      err instanceof Error
        ? err.message
        : "INDEX_PAYLOAD_INVALID: reject, don't strip prototype keys."
    );
  }
  const looksSigned =
    Boolean(envelope) &&
    typeof envelope === "object" &&
    envelope !== null &&
    ("signature" in envelope || "keyId" in envelope);

  if (!looksSigned) {
    if (requireSigned) {
      return failVerify(
        options,
        INDEX_SIGNATURE_INVALID,
        "Signed index mode requires a keyId and Ed25519 signature."
      );
    }
    const parsed = SignedIndexPayloadSchema.safeParse(envelope);
    if (!parsed.success) {
      return failVerify(
        options,
        INDEX_PAYLOAD_INVALID,
        parsed.error.issues[0]?.message ?? "Index payload is invalid."
      );
    }
    const digestFailure = checkArtifactDigests(parsed.data, options);
    if (digestFailure) return digestFailure;
    auditIndex(options.audit, {
      sessionId: options.sessionId,
      agentId: options.agentId,
      toolName: "index.verify",
      outcome: "allow",
      code: INDEX_VERIFY_OK,
      reason: "Unsigned index accepted because signed index mode is disabled.",
    });
    return {
      ok: true,
      code: INDEX_VERIFY_OK,
      payload: parsed.data,
      keyId: "",
      verifiedEntries: [],
    };
  }

  const parsedEnvelope = SignedIndexEnvelopeSchema.safeParse(envelope);
  if (!parsedEnvelope.success) {
    return failVerify(
      options,
      INDEX_SIGNATURE_INVALID,
      parsedEnvelope.error.issues[0]?.message ?? "Signed index envelope is invalid."
    );
  }

  const { payload, keyId, signature } = parsedEnvelope.data;
  const trusted = trustStore.getKey(keyId);
  if (!trusted) {
    return failVerify(
      options,
      INDEX_UNTRUSTED_KEY,
      `Index key '${keyId}' is not in the trust store.`
    );
  }
  if (trusted.revoked) {
    return failVerify(
      options,
      INDEX_KEY_REVOKED,
      `Index key '${keyId}' has been revoked.`
    );
  }
  if (!verifyPayloadSignature(payload, signature, trusted.publicKeyPem)) {
    return failVerify(
      options,
      INDEX_SIGNATURE_INVALID,
      `Ed25519 signature for key '${keyId}' is invalid.`
    );
  }

  const digestFailure = checkArtifactDigests(payload, options);
  if (digestFailure) return digestFailure;

  auditIndex(options.audit, {
    sessionId: options.sessionId,
    agentId: options.agentId,
    toolName: "index.verify",
    outcome: "allow",
    code: INDEX_VERIFY_OK,
    reason: `Signed index '${payload.indexId}' verified with key '${keyId}'.`,
    evidenceSha256: sha256Hex(canonicalIndexPayload(payload)),
  });
  return {
    ok: true,
    code: INDEX_VERIFY_OK,
    payload,
    keyId,
    verifiedEntries: brandVerifiedEntries(payload, keyId),
  };
}

export class IndexTrustStore {
  readonly storePath: string;
  private readonly audit?: Pick<AuditLog, "append">;
  private readonly sessionId: string;
  private readonly agentId: string;
  private keys = new Map<string, TrustedIndexKey>();

  constructor(options: IndexTrustStoreOptions) {
    this.storePath = path.resolve(options.storePath);
    this.audit = options.audit;
    this.sessionId = options.sessionId ?? "index";
    this.agentId = options.agentId ?? "operator";
    this.load();
  }

  addKey(keyId: string, publicKeyPem: string): TrustedIndexKey {
    if (!isKeyId(keyId)) {
      throw new Error("keyId must be a safe identifier.");
    }
    if (this.keys.has(keyId)) {
      throw new Error(`Index key '${keyId}' already exists.`);
    }
    const record: TrustedIndexKey = {
      keyId,
      publicKeyPem: assertPublicKeyPem(publicKeyPem),
      addedAt: new Date().toISOString(),
      revoked: false,
    };
    this.keys.set(keyId, record);
    this.persist();
    auditIndex(this.audit, {
      sessionId: this.sessionId,
      agentId: this.agentId,
      toolName: "index.keys.add",
      outcome: "allow",
      code: INDEX_KEY_ADDED,
      reason: `Trusted index key '${keyId}' added.`,
    });
    return { ...record };
  }

  revokeKey(keyId: string): TrustedIndexKey {
    const existing = this.keys.get(keyId);
    if (!existing) {
      throw new Error(`Index key '${keyId}' was not found.`);
    }
    if (existing.revoked) {
      return { ...existing };
    }
    const revoked: TrustedIndexKey = {
      ...existing,
      revoked: true,
      revokedAt: new Date().toISOString(),
    };
    this.keys.set(keyId, revoked);
    this.persist();
    auditIndex(this.audit, {
      sessionId: this.sessionId,
      agentId: this.agentId,
      toolName: "index.keys.revoke",
      outcome: "allow",
      code: INDEX_KEY_REVOKED_OK,
      reason: `Trusted index key '${keyId}' revoked.`,
    });
    return { ...revoked };
  }

  listKeys(): TrustedIndexKey[] {
    return [...this.keys.values()]
      .map((key) => ({ ...key }))
      .sort((a, b) => a.keyId.localeCompare(b.keyId));
  }

  getKey(keyId: string): TrustedIndexKey | undefined {
    const found = this.keys.get(keyId);
    return found ? { ...found } : undefined;
  }

  private load(): void {
    if (!fs.existsSync(this.storePath)) {
      this.keys = new Map();
      return;
    }
    const raw = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(raw) as TrustStoreFile;
    const next = new Map<string, TrustedIndexKey>();
    for (const key of parsed.keys ?? []) {
      if (!key?.keyId || !key.publicKeyPem) continue;
      next.set(key.keyId, {
        keyId: key.keyId,
        publicKeyPem: key.publicKeyPem,
        addedAt: key.addedAt,
        revoked: Boolean(key.revoked),
        revokedAt: key.revokedAt,
      });
    }
    this.keys = next;
  }

  private persist(): void {
    const dir = path.dirname(this.storePath);
    fs.mkdirSync(dir, { recursive: true, mode: TRUST_DIR_MODE });
    const payload: TrustStoreFile = {
      version: 1,
      keys: this.listKeys(),
    };
    const temp = path.join(
      dir,
      `.${path.basename(this.storePath)}.${process.pid}.${Date.now()}.tmp`
    );
    fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, {
      mode: TRUST_STORE_MODE,
    });
    fs.renameSync(temp, this.storePath);
    try {
      fs.chmodSync(this.storePath, TRUST_STORE_MODE);
    } catch {
      // best-effort on filesystems without POSIX permissions
    }
  }
}

export function defaultIndexTrustStorePath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), "index-trust.json");
}
