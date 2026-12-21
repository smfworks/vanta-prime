import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProviderRegistry } from "@vanta-prime/backends";
import {
  AuditLog,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import { Verifier } from "@vanta-prime/verify";
import { MediaGenerateError, MediaGenerateService } from "../generate.js";
import { ArtifactStore } from "../store.js";
import { TINY_PNG } from "../mime.js";
import { bindMediaGenerateHost } from "../host.js";
import { bundledMediaPluginDir } from "../pluginDir.js";

const servers: http.Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
  bindMediaGenerateHost(undefined);
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        })
    )
  );
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function listen(
  handler: http.RequestListener
): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unable to bind test media provider."));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${address.port}/v1` });
    });
    server.on("error", reject);
  });
}

function setup(options: {
  mediaEnabled?: boolean;
  approval?: "ask" | "allow";
  lockdown?: boolean;
  registry: ProviderRegistry;
  fetch?: typeof fetch;
}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-media-gen-"));
  dirs.push(workspace);
  let settings = loadDefaultSettings(workspace);
  if (options.mediaEnabled) {
    settings = applySettingsPatch(
      settings,
      {
        capabilities: {
          "media.generate": {
            enabled: true,
            approval: options.approval ?? "allow",
          },
        },
      },
      workspace
    );
  }
  const audit = new AuditLog(path.join(workspace, "audit.sqlite"));
  const policy = new PolicyEngine(settings, { audit });
  const store = new ArtifactStore({ workspaceRoot: workspace, audit });
  const verifier = new Verifier({ policy, workspaceRoot: workspace });
  const service = new MediaGenerateService({
    workspaceRoot: workspace,
    settings: () => settings,
    policy,
    audit,
    store,
    registry: () => options.registry,
    verifier,
    isLockdown: () => options.lockdown === true,
    fetch: options.fetch,
    requestApproval: async () => true,
  });
  return { workspace, audit, policy, store, service };
}

describe("MediaGenerateService", () => {
  it("denies generation when media.generate is OFF", async () => {
    const registry = new ProviderRegistry();
    registry.register({
      id: "mock-media",
      kind: "mock",
      roles: ["media"],
      baseUrl: "",
      declaredHosts: [],
      secretRef: "none",
      model: "mock-image",
    });
    registry.setFallbackChain("media", ["mock-media"]);
    const { service, audit } = setup({ registry, mediaEnabled: false });
    await expect(service.generate({ prompt: "nope" })).rejects.toMatchObject({
      code: "CAPABILITY_DISABLED",
    });
    expect(audit.listAll().some((entry) => entry.code === "ARTIFACT_CREATED")).toBe(
      false
    );
    audit.close();
  });

  it("blocks generation under Integrity Lockdown", async () => {
    const registry = new ProviderRegistry();
    registry.register({
      id: "mock-media",
      kind: "mock",
      roles: ["media"],
      baseUrl: "",
      declaredHosts: [],
      secretRef: "none",
      model: "mock-image",
    });
    registry.setFallbackChain("media", ["mock-media"]);
    const { service, audit } = setup({
      registry,
      mediaEnabled: true,
      lockdown: true,
    });
    await expect(service.generate({ prompt: "locked" })).rejects.toBeInstanceOf(
      MediaGenerateError
    );
    await expect(service.generate({ prompt: "locked" })).rejects.toMatchObject({
      code: "INTEGRITY_LOCKDOWN",
    });
    audit.close();
  });

  it("generates through a local mock HTTP media provider and verifies provenance", async () => {
    const { url } = await listen((req, res) => {
      if (req.url === "/v1/images/generations" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: TINY_PNG.toString("base64") }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const registry = new ProviderRegistry();
    registry.register({
      id: "local-media",
      kind: "openai-compatible",
      roles: ["media"],
      baseUrl: url,
      declaredHosts: ["127.0.0.1"],
      secretRef: "none",
      model: "image-model",
    });
    registry.setFallbackChain("media", ["local-media"]);
    const { service, store, audit } = setup({
      registry,
      mediaEnabled: true,
      approval: "allow",
    });

    const result = await service.generate({
      prompt: "a tiny png",
      kind: "image",
      sessionId: "sess-media",
    });
    expect(result.ok).toBe(true);
    expect(result.artifact.mimeType).toBe("image/png");
    expect(store.verifyArtifact(result.artifact.artifactId).ok).toBe(true);
    expect(audit.verifyChain().ok).toBe(true);
    expect(
      audit.listAll().some(
        (entry) =>
          entry.code === "ARTIFACT_CREATED" &&
          entry.reason?.includes(result.artifact.artifactSha256)
      )
    ).toBe(true);
    audit.close();
  });

  it("rejects an undeclared outbound host before calling the provider", async () => {
    const registry = new ProviderRegistry();
    registry.register({
      id: "bad-media",
      kind: "openai-compatible",
      roles: ["media"],
      baseUrl: "http://127.0.0.1:9/v1",
      declaredHosts: ["example.invalid"],
      secretRef: "none",
      model: "image-model",
    });
    registry.setFallbackChain("media", ["bad-media"]);
    const { service, audit } = setup({
      registry,
      mediaEnabled: true,
      approval: "allow",
    });
    await expect(service.generate({ prompt: "host" })).rejects.toMatchObject({
      code: "UNDECLARED_OUTBOUND_HOST",
    });
    audit.close();
  });

  it("ships a bundled first-party media plugin with verify declarations", () => {
    const pluginDir = bundledMediaPluginDir();
    expect(fs.existsSync(path.join(pluginDir, "vanta-plugin.json"))).toBe(true);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "vanta-plugin.json"), "utf8")
    ) as { id: string; runtime: string; contributes: { tools: Array<{ name: string }> } };
    expect(manifest.id).toBe("vanta.media");
    expect(manifest.runtime).toBe("in-process");
    expect(manifest.contributes.tools[0]?.name).toBe("media_generate");
  });
});
