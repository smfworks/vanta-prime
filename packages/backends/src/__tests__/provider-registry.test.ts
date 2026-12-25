import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog, parseSettings } from "@vanta-prime/policy";
import {
  PROVIDER_IMAGE_INVALID,
  PROVIDER_UNDECLARED_HOST,
  PROVIDER_VISION_UNAVAILABLE,
  ProviderRegistry,
  invokeRoleHttp,
  scrubImagePayloads,
  validateImageDataUri,
  validateImageFile,
} from "../index.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const JPEG_1X1 = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/aAAgBAQABPxA=",
  "base64"
);

const dirs: string[] = [];
const servers: http.Server[] = [];
const audits: AuditLog[] = [];

afterEach(async () => {
  while (servers.length) {
    const server = servers.pop();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  while (audits.length) {
    audits.pop()?.close();
  }
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-providers-"));
  dirs.push(dir);
  return dir;
}

function listen(
  handler: http.RequestListener
): Promise<{ url: string; port: number }> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("bind failed"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}/v1`,
        port: address.port,
      });
    });
    server.on("error", reject);
  });
}

function pngDataUri(): string {
  return `data:image/png;base64,${PNG_1X1.toString("base64")}`;
}

describe("ProviderRegistry", () => {
  it("routes roles and fails over on HTTP 503 with an audit receipt", async () => {
    const dir = tempDir();
    const audit = new AuditLog(path.join(dir, "audit.db"));
    audits.push(audit);

    const primary = await listen((_req, res) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unavailable" }));
    });
    const secondary = await listen((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url?.includes("/embeddings")) {
        res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }] }));
        return;
      }
      if (req.url?.includes("/images/generations")) {
        res.end(JSON.stringify({ data: [{ url: "generated" }] }));
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    });

    const settings = parseSettings(
      {
        providers: {
          activeId: "primary-chat",
          entries: [
            {
              id: "primary-chat",
              label: "Primary",
              kind: "local-http",
              baseUrl: primary.url,
              model: "chat-a",
              roles: ["chat", "vision"],
              declaredHosts: ["127.0.0.1"],
              secretRef: "none",
            },
            {
              id: "secondary-chat",
              label: "Secondary",
              kind: "local-http",
              baseUrl: secondary.url,
              model: "chat-b",
              roles: ["chat", "vision", "embeddings", "media"],
              declaredHosts: ["127.0.0.1"],
              secretRef: "none",
            },
          ],
          fallbackChains: {
            chat: ["primary-chat", "secondary-chat"],
            vision: ["primary-chat", "secondary-chat"],
            embeddings: ["secondary-chat"],
            media: ["secondary-chat"],
          },
        },
      },
      dir
    );

    const registry = ProviderRegistry.fromSettings(settings);
    const chat = await invokeRoleHttp(
      registry,
      "chat",
      { model: "chat-a", messages: [{ role: "user", content: "hi" }] },
      { audit, sessionId: "s1", agentId: "operator" }
    );
    expect(chat.receipt.answeredBy).toBe("secondary-chat");
    expect(chat.receipt.skipped[0]?.providerId).toBe("primary-chat");

    const vision = await invokeRoleHttp(registry, "vision", {
      model: "chat-a",
      messages: [{ role: "user", content: "see" }],
    });
    expect(vision.receipt.answeredBy).toBe("secondary-chat");

    const embeddings = await invokeRoleHttp(registry, "embeddings", {
      model: "embed",
      input: "hello",
    });
    expect(embeddings.receipt.answeredBy).toBe("secondary-chat");

    const media = await invokeRoleHttp(registry, "media", {
      model: "image",
      prompt: "a square",
    });
    expect(media.receipt.answeredBy).toBe("secondary-chat");

    const tail = audit.tail(20);
    expect(JSON.stringify(tail)).toContain("PROVIDER_FALLBACK");
    expect(audit.verifyChain()).toEqual({ ok: true, count: tail.length });
  });

  it("fails over on timeout and connection refusal", async () => {
    const dir = tempDir();
    const secondary = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    const registry = new ProviderRegistry();
    registry.register({
      id: "down",
      kind: "local-http",
      roles: ["chat"],
      baseUrl: "http://127.0.0.1:1/v1",
      declaredHosts: ["127.0.0.1"],
      secretRef: "none",
      timeoutMs: 200,
    });
    registry.register({
      id: "up",
      kind: "local-http",
      roles: ["chat"],
      baseUrl: secondary.url,
      declaredHosts: ["127.0.0.1"],
      secretRef: "none",
    });
    registry.setFallbackChain("chat", ["down", "up"]);
    const result = await invokeRoleHttp(registry, "chat", {
      model: "m",
      messages: [],
    });
    expect(result.receipt.answeredBy).toBe("up");
    expect(result.receipt.skipped[0]?.providerId).toBe("down");
    expect(dir).toBeTruthy();
  });

  it("blocks undeclared hosts without falling over and redacts secrets", async () => {
    const dir = tempDir();
    const audit = new AuditLog(path.join(dir, "audit.db"));
    audits.push(audit);
    const secret = "super-secret-provider-token";
    process.env.VP_REGISTRY_TEST_KEY = secret;
    try {
      const registry = new ProviderRegistry({
        env: process.env,
      });
      registry.register({
        id: "blocked",
        kind: "openai-compatible",
        roles: ["chat"],
        baseUrl: "http://127.0.0.1:9/v1",
        declaredHosts: ["example.invalid"],
        secretRef: "env:VP_REGISTRY_TEST_KEY",
      });
      registry.register({
        id: "backup",
        kind: "local-http",
        roles: ["chat"],
        baseUrl: "http://127.0.0.1:9/v1",
        declaredHosts: ["127.0.0.1"],
        secretRef: "none",
      });
      registry.setFallbackChain("chat", ["blocked", "backup"]);
      await expect(
        invokeRoleHttp(registry, "chat", { model: "m", messages: [] }, { audit })
      ).rejects.toMatchObject({ code: PROVIDER_UNDECLARED_HOST });
      const dumped = JSON.stringify(audit.tail(10));
      expect(dumped).toContain("UNDECLARED_OUTBOUND_HOST");
      expect(dumped).not.toContain(secret);
      expect(audit.verifyChain().ok).toBe(true);
    } finally {
      delete process.env.VP_REGISTRY_TEST_KEY;
    }
  });

  it("does not fail over past integrity lockdown", async () => {
    const registry = new ProviderRegistry();
    registry.register({
      id: "only",
      kind: "mock",
      roles: ["chat"],
      baseUrl: "",
      declaredHosts: [],
      secretRef: "none",
    });
    registry.setFallbackChain("chat", ["only"]);
    await expect(
      registry.invokeRole("chat", async () => "nope", { lockdown: true })
    ).rejects.toMatchObject({ code: "INTEGRITY_LOCKDOWN" });
  });
});

describe("multimodal image validation", () => {
  it("accepts PNG and JPEG, hashes payloads, and rejects bad MIME or size", () => {
    const dir = tempDir();
    const pngPath = path.join(dir, "pixel.png");
    fs.writeFileSync(pngPath, PNG_1X1);
    const png = validateImageFile(dir, "pixel.png", []);
    expect(png.mimeType).toBe("image/png");
    expect(png.imageSha256).toBe(
      crypto.createHash("sha256").update(PNG_1X1).digest("hex")
    );

    const jpeg = validateImageDataUri(
      `data:image/jpeg;base64,${JPEG_1X1.toString("base64")}`
    );
    expect(jpeg.mimeType).toBe("image/jpeg");

    expect(() =>
      validateImageDataUri("data:image/svg+xml;base64,PHN2Zy8+")
    ).toThrow(/MIME|Image/);

    expect(() =>
      validateImageDataUri(pngDataUri(), { maxImageBytes: 8 })
    ).toThrow(/max size/);

    const scrubbed = scrubImagePayloads({
      prompt: "look",
      dataUri: pngDataUri(),
    }) as { dataUri: string };
    expect(scrubbed.dataUri).toBe("[image payload redacted]");
    expect(JSON.stringify(scrubbed)).not.toContain(PNG_1X1.toString("base64"));
  });

  it("rejects a vision request when no vision provider is configured", () => {
    const registry = new ProviderRegistry();
    registry.register({
      id: "chat-only",
      kind: "mock",
      roles: ["chat"],
      baseUrl: "",
      declaredHosts: [],
      secretRef: "none",
    });
    registry.setFallbackChain("chat", ["chat-only"]);
    expect(() => registry.selectRoleForMessages(true)).toThrow(
      PROVIDER_VISION_UNAVAILABLE
    );
  });

  it("rejects image paths outside the workspace", () => {
    const dir = tempDir();
    expect(() => validateImageFile(dir, "../outside.png", [])).toThrow();
    expect(PROVIDER_IMAGE_INVALID).toBe("PROVIDER_IMAGE_INVALID");
  });
});
