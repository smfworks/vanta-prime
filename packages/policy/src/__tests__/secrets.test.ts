import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SECRET_FILE_PERMISSIONS,
  SECRET_REF_REQUIRED,
  SettingsStore,
  applySettingsPatch,
  describeSecretRef,
  loadDefaultSettings,
  parseSettings,
  resolveActiveProvider,
  resolveSecretRef,
  secretStatusForRef,
} from "../index.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-secrets-"));
  dirs.push(dir);
  return dir;
}

describe("secret references", () => {
  it("loads settings.json without providers using safe defaults", () => {
    const settings = parseSettings(
      { capabilities: {}, regulatory: {}, network: {} },
      "/tmp/vp-workspace"
    );
    expect(settings.providers.activeId).toBe("local-default");
    expect(settings.providers.entries).toHaveLength(1);
    expect(settings.providers.entries[0]?.id).toBe("local-default");
    expect(settings.providers.entries[0]?.kind).toBe("openai-compatible");
  });

  it("rejects plaintext API keys with SECRET_REF_REQUIRED and never writes them", () => {
    const dir = tempDir();
    const store = new SettingsStore(dir);
    const before = store.loadSync();
    expect(() =>
      parseSettings(
        {
          providers: {
            activeId: "hosted",
            entries: [
              {
                id: "hosted",
                label: "Hosted",
                kind: "openai-compatible",
                baseUrl: "http://127.0.0.1:8080/v1",
                model: "local-model",
                apiKeyRef: "sk-1234plaintextsecretvalue",
              },
            ],
          },
        },
        dir
      )
    ).toThrow(/SECRET_REF_REQUIRED/);

    expect(() =>
      applySettingsPatch(
        before,
        {
          providers: {
            entries: [
              {
                id: "hosted",
                label: "Hosted",
                kind: "openai-compatible",
                baseUrl: "http://127.0.0.1:8080/v1",
                model: "local-model",
                apiKey: "sk-1234plaintextsecretvalue",
              } as never,
            ],
          },
        },
        dir
      )
    ).toThrow(/SECRET_REF_REQUIRED/);

    store.saveSync(before);
    const raw = fs.readFileSync(store.path, "utf8");
    expect(raw).not.toContain("sk-1234plaintextsecretvalue");
    expect(raw).not.toContain("apiKey\":");
  });

  it("resolves env:MY_KEY and file: secrets with permission checks", () => {
    const dir = tempDir();
    const envResolved = resolveSecretRef("env:MY_KEY", {
      env: { MY_KEY: "env-secret-value" },
    });
    expect(envResolved).toEqual({ ok: true, value: "env-secret-value" });

    const secretPath = path.join(dir, "provider.key");
    fs.writeFileSync(secretPath, "  file-secret-value\n", { mode: 0o600 });
    fs.chmodSync(secretPath, 0o600);
    const fileResolved = resolveSecretRef(`file:${secretPath}`, { homeDir: dir });
    expect(fileResolved).toEqual({ ok: true, value: "file-secret-value" });
    expect(secretStatusForRef(`file:${secretPath}`, { homeDir: dir })).toBe("resolved");

    if (process.platform !== "win32") {
      fs.chmodSync(secretPath, 0o644);
      const denied = resolveSecretRef(`file:${secretPath}`, { homeDir: dir });
      expect(denied.ok).toBe(false);
      if (!denied.ok) {
        expect(denied.code).toBe(SECRET_FILE_PERMISSIONS);
      }
      expect(secretStatusForRef(`file:${secretPath}`, { homeDir: dir })).toBe(
        "invalid_perms"
      );
    }
  });

  it("describes secret refs without returning secret values", () => {
    expect(describeSecretRef("env:MY_KEY")).toEqual({
      scheme: "env",
      display: "env:MY_KEY",
    });
    expect(describeSecretRef(undefined).display).toBe("none");
    expect(JSON.stringify(describeSecretRef("env:MY_KEY"))).not.toContain(
      "env-secret-value"
    );
  });

  it("resolves the active provider from settings before env fallback", () => {
    const settings = loadDefaultSettings("/tmp/vp-workspace");
    const fromSettings = resolveActiveProvider(settings, {
      env: {},
      applyEnvOverrides: true,
    });
    expect(fromSettings.source).toBe("settings");
    expect(fromSettings.baseUrl).toBe("http://127.0.0.1:11434/v1");

    const fromEnv = resolveActiveProvider(settings, {
      env: {
        VANTA_LLM_URL: "http://127.0.0.1:8080/v1",
        VANTA_LLM_MODEL: "override-model",
      },
    });
    expect(fromEnv.baseUrl).toBe("http://127.0.0.1:8080/v1");
    expect(fromEnv.model).toBe("override-model");
    expect(fromEnv.source).toBe("env");
  });

  it("rejects raw bearer tokens as apiKeyRef", () => {
    expect(() =>
      parseSettings(
        {
          providers: {
            activeId: "local-default",
            entries: [
              {
                id: "local-default",
                label: "Local OpenAI-compatible",
                baseUrl: "http://127.0.0.1:11434/v1",
                model: "llama3.3",
                apiKeyRef: "Bearer abcdefghijklmnop",
              },
            ],
          },
        },
        "/tmp/vp-workspace"
      )
    ).toThrow(new RegExp(SECRET_REF_REQUIRED));
  });
});
