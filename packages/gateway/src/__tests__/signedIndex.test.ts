import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  digestSkillDirectory,
  generateIndexKeyPair,
  signIndex,
  type SignedIndexPayload,
} from "@vanta-prime/skills";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

class TestClient {
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse;
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
      }
    });
  }

  static connect(port: number, token: string): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
    return new Promise((resolve, reject) => {
      ws.once("open", () => resolve(new TestClient(ws)));
      ws.once("error", reject);
    });
  }

  rpc(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

let workspace: string | undefined;
let handle: GatewayHandle | undefined;
let client: TestClient | undefined;

afterEach(async () => {
  client?.close();
  client = undefined;
  if (handle) {
    await handle.close();
    handle = undefined;
  }
  if (workspace) {
    fs.rmSync(workspace, { recursive: true, force: true });
    workspace = undefined;
  }
});

async function startGateway(): Promise<TestClient> {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-index-"));
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    integrityCheckIntervalMs: 0,
  });
  client = await TestClient.connect(handle.port, TOKEN);
  return client;
}

function writeSkill(root: string, name: string): void {
  const skillDir = path.join(root, name);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, "SKILL.md"),
    `---
name: ${name}
description: ${name} helper skill.
---

Summarize the requested notes.
`
  );
}

describe("gateway index and skills.import RPCs", () => {
  it("round-trips index key management, signed verify, and skills.import", async () => {
    const c = await startGateway();
    const pair = generateIndexKeyPair("ops-1");

    const added = await c.rpc("index.keys.add", {
      keyId: pair.keyId,
      publicKeyPem: pair.publicKeyPem,
    });
    expect(added.error).toBeUndefined();
    expect(added.result).toMatchObject({ ok: true, key: { keyId: "ops-1" } });

    const listed = await c.rpc("index.keys.list");
    expect(
      (listed.result as { keys: Array<{ keyId: string }> }).keys.map((key) => key.keyId)
    ).toEqual(["ops-1"]);

    const artifactPath = path.join(workspace!, "artifact.txt");
    fs.writeFileSync(artifactPath, "gateway artifact\n");
    const sha256 = crypto
      .createHash("sha256")
      .update(fs.readFileSync(artifactPath))
      .digest("hex");
    const payload: SignedIndexPayload = {
      version: 1,
      indexId: "gateway-index",
      publishedAt: "2026-12-22T00:00:00.000Z",
      entries: [
        {
          id: "release-notes",
          kind: "skill",
          version: "1.0.0",
          sha256,
          declaredCapabilities: [],
          relativePath: "artifact.txt",
          metadata: {},
        },
      ],
    };
    const envelope = signIndex(payload, pair.keyId, pair.privateKeyPem);
    const verified = await c.rpc("index.verify", {
      envelope,
      requireSigned: true,
      artifacts: [{ id: "release-notes", path: artifactPath }],
    });
    expect(verified.error).toBeUndefined();
    expect(verified.result).toMatchObject({ ok: true, keyId: "ops-1" });

    const tampered = await c.rpc("index.verify", {
      envelope: { ...envelope, payload: { ...payload, indexId: "nope" } },
      requireSigned: true,
    });
    expect(tampered.result).toMatchObject({
      ok: false,
      code: "INDEX_SIGNATURE_INVALID",
    });

    const source = path.join(workspace!, "library");
    writeSkill(source, "release-notes");
    const skillDigest = digestSkillDirectory(path.join(source, "release-notes"));
    const importEnvelope = signIndex(
      {
        version: 1,
        indexId: "gateway-import-index",
        publishedAt: "2026-12-22T00:00:00.000Z",
        entries: [
          {
            id: "release-notes",
            kind: "skill",
            version: "1.0.0",
            sha256: skillDigest,
            declaredCapabilities: [],
            relativePath: "release-notes",
            metadata: {},
          },
        ],
      },
      pair.keyId,
      pair.privateKeyPem
    );
    const imported = await c.rpc("skills.import", {
      sourceDir: source,
      targetDir: path.join(workspace!, "skills"),
      envelope: importEnvelope,
    });
    expect(imported.error).toBeUndefined();
    expect(imported.result).toMatchObject({ ok: true });
    expect(
      fs.existsSync(path.join(workspace!, "skills", "release-notes", "SKILL.md"))
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(workspace!, "skills", "release-notes", ".vanta-provenance.json")
      )
    ).toBe(true);

    const listedSkills = await c.rpc("skills.list");
    expect(
      (listedSkills.result as { skills: Array<{ name: string }> }).skills.map(
        (skill) => skill.name
      )
    ).toContain("release-notes");

    const revoked = await c.rpc("index.keys.revoke", { keyId: "ops-1" });
    expect(revoked.result).toMatchObject({ ok: true, key: { revoked: true } });
    const afterRevoke = await c.rpc("index.verify", {
      envelope,
      requireSigned: true,
    });
    expect(afterRevoke.result).toMatchObject({
      ok: false,
      code: "INDEX_KEY_REVOKED",
    });

    const audit = new AuditLog(path.join(workspace!, "vanta.db"));
    const codes = audit.listAll().map((entry) => entry.code);
    expect(codes).toContain("INDEX_KEY_ADDED");
    expect(codes).toContain("INDEX_VERIFY_OK");
    expect(codes).toContain("SKILL_IMPORT_OK");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });
});
