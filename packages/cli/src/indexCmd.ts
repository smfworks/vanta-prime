import fs from "node:fs";
import path from "node:path";
import { AuditLog } from "@vanta-prime/policy";
import {
  IndexTrustStore,
  defaultIndexTrustStorePath,
  generateIndexKeyPair,
  parseSignedIndexPayload,
  signIndex,
  verifySignedIndex,
  type IndexArtifactInput,
  type SignedIndexEnvelope,
} from "@vanta-prime/skills";
import type { CliFlags } from "./args.js";
import {
  HOME_DIR_MODE,
  SECRET_FILE_MODE,
  ensureDir,
  isInitialized,
  writeSecretFile,
  type HomeLayout,
} from "./home.js";
import { fail, printJson, printLine } from "./output.js";

function requireInitialized(layout: HomeLayout, json: boolean): number | null {
  if (isInitialized(layout)) return null;
  return fail(
    `Vanta Prime is not initialized at ${layout.home}. Run 'vanta init' first.`,
    json
  );
}

function openTrust(layout: HomeLayout, audit: AuditLog): IndexTrustStore {
  return new IndexTrustStore({
    storePath: defaultIndexTrustStorePath(layout.workspace),
    audit,
    sessionId: "cli",
    agentId: "operator",
  });
}

function defaultPrivateKeyPath(layout: HomeLayout, keyId: string): string {
  return path.join(layout.dataDir, "index-keys", `${keyId}.pem`);
}

function readJsonFile(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
}

function parseArtifacts(values: string[] | undefined): IndexArtifactInput[] {
  if (!values || values.length === 0) return [];
  return values.map((value) => {
    const eq = value.indexOf("=");
    if (eq <= 0) {
      throw new Error("Artifacts must use id=path.");
    }
    return { id: value.slice(0, eq), path: value.slice(eq + 1) };
  });
}

export async function cmdIndex(
  layout: HomeLayout,
  flags: CliFlags,
  action: string,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;

  const audit = new AuditLog(layout.auditDbPath);
  try {
    const store = openTrust(layout, audit);
    switch (action) {
      case "keygen": {
        const keyId = flags.keyId?.trim() || flags.id?.trim() || rest[0]?.trim();
        if (!keyId) {
          return fail("Usage: vanta index keygen --key-id <id> [--out <dir>]", flags.json);
        }
        const pair = generateIndexKeyPair(keyId);
        store.addKey(pair.keyId, pair.publicKeyPem);
        const outDir = flags.out?.trim()
          ? path.resolve(flags.out)
          : path.join(layout.dataDir, "index-keys");
        ensureDir(outDir, HOME_DIR_MODE);
        const privatePath = path.join(outDir, `${keyId}.pem`);
        const publicPath = path.join(outDir, `${keyId}.pub.pem`);
        if ((fs.existsSync(privatePath) || fs.existsSync(publicPath)) && !flags.force) {
          return fail(
            `Key files already exist in ${outDir}. Re-run with --force to replace them.`,
            flags.json
          );
        }
        writeSecretFile(privatePath, pair.privateKeyPem);
        fs.writeFileSync(publicPath, pair.publicKeyPem, { mode: SECRET_FILE_MODE });
        const payload = {
          ok: true,
          keyId,
          publicKeyPath: publicPath,
          privateKeyPath: privatePath,
          publicKeyPem: pair.publicKeyPem,
        };
        if (flags.json) printJson(payload);
        else {
          printLine(`Generated Ed25519 index key '${keyId}'.`);
          printLine(`Public key: ${publicPath}`);
          printLine(`Private key: ${privatePath}`);
        }
        return 0;
      }
      case "keys": {
        const sub = rest[0]?.trim();
        if (!sub || sub === "list") {
          const keys = store.listKeys().map((key) => ({
            keyId: key.keyId,
            addedAt: key.addedAt,
            revoked: key.revoked,
            revokedAt: key.revokedAt ?? null,
          }));
          if (flags.json) printJson({ ok: true, keys });
          else if (keys.length === 0) printLine("No trusted index keys.");
          else {
            for (const key of keys) {
              printLine(
                `${key.keyId}  ${key.revoked ? "revoked" : "active"}  ${key.addedAt}`
              );
            }
          }
          return 0;
        }
        if (sub === "add") {
          const keyId = flags.keyId?.trim() || flags.id?.trim() || rest[1]?.trim();
          const pemPath = flags.publicKey?.trim() || rest[2]?.trim();
          if (!keyId || !pemPath) {
            return fail(
              "Usage: vanta index keys add --key-id <id> --public-key <pem>",
              flags.json
            );
          }
          const pem = fs.readFileSync(path.resolve(pemPath), "utf8");
          const added = store.addKey(keyId, pem);
          if (flags.json) printJson({ ok: true, key: added });
          else printLine(`Added trusted index key '${added.keyId}'.`);
          return 0;
        }
        if (sub === "revoke") {
          const keyId = flags.keyId?.trim() || flags.id?.trim() || rest[1]?.trim();
          if (!keyId) {
            return fail("Usage: vanta index keys revoke --key-id <id>", flags.json);
          }
          const revoked = store.revokeKey(keyId);
          if (flags.json) printJson({ ok: true, key: revoked });
          else printLine(`Revoked index key '${revoked.keyId}'.`);
          return 0;
        }
        return fail(
          "Usage: vanta index keys | vanta index keys add | vanta index keys revoke",
          flags.json
        );
      }
      case "sign": {
        const payloadPath = rest[0]?.trim();
        const keyId = flags.keyId?.trim() || flags.id?.trim();
        if (!payloadPath || !keyId) {
          return fail(
            "Usage: vanta index sign <payload.json> --key-id <id> [--key <pem>]",
            flags.json
          );
        }
        const privatePath = flags.key?.trim()
          ? path.resolve(flags.key)
          : defaultPrivateKeyPath(layout, keyId);
        const payload = parseSignedIndexPayload(readJsonFile(path.resolve(payloadPath)));
        const envelope = signIndex(
          payload,
          keyId,
          fs.readFileSync(privatePath, "utf8")
        );
        if (flags.json) printJson(envelope);
        else printLine(JSON.stringify(envelope, null, 2));
        return 0;
      }
      case "verify": {
        const envelopePath = rest[0]?.trim();
        if (!envelopePath) {
          return fail(
            "Usage: vanta index verify <envelope.json> [--require-signed] [--artifact id=path]",
            flags.json
          );
        }
        const parsed = readJsonFile(path.resolve(envelopePath));
        const artifacts = parseArtifacts(flags.artifact);
        const result = verifySignedIndex(parsed, store, {
          requireSigned: flags.requireSigned || Boolean(
            parsed &&
              typeof parsed === "object" &&
              parsed !== null &&
              "signature" in (parsed as SignedIndexEnvelope)
          ),
          artifacts: artifacts.length > 0 ? artifacts : undefined,
          audit,
          sessionId: "cli",
          agentId: "operator",
        });
        if (flags.json) printJson(result);
        else if (result.ok) {
          printLine(`Index verified (${result.payload.indexId}, key ${result.keyId || "unsigned"}).`);
        } else {
          return fail(`${result.code}: ${result.reason}`, flags.json, {
            code: result.code,
          });
        }
        return result.ok ? 0 : 1;
      }
      default:
        return fail(
          "Usage: vanta index keygen | keys | sign | verify",
          flags.json
        );
    }
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  } finally {
    audit.close();
  }
}
