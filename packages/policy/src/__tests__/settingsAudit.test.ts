import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  SETTINGS_CHANGED_CODE,
  SettingsStore,
  applySettingsPatch,
  buildSettingsChangeDigest,
  commitAuditedSettingsChange,
  formatSettingsChangedReason,
  loadDefaultSettings,
  redactSettingsSnapshot,
} from "../index.js";

let workspace: string;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-settings-audit-"));
});

afterEach(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("settings change digest", () => {
  it("summarizes capability toggles and approval-mode changes", () => {
    const before = loadDefaultSettings(workspace);
    const after = applySettingsPatch(
      before,
      {
        capabilities: {
          "shell.localExec": { enabled: true, approval: "allow" },
        },
      },
      workspace
    );
    const digest = buildSettingsChangeDigest(before, after);
    expect(digest.changed).toBe(true);
    expect(digest.fields).toEqual([
      "capabilities.shell.localExec.enabled",
      "capabilities.shell.localExec.approval",
    ]);
    expect(digest.summary).toContain("shell.localExec enabled false -> true");
    expect(digest.summary).toContain("shell.localExec approval ask -> allow");
    expect(digest.beforeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(digest.afterSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(digest.beforeSha256).not.toBe(digest.afterSha256);
    const beforeCaps = (digest.before as { capabilities: Record<string, { enabled: boolean }> })
      .capabilities;
    const afterCaps = (digest.after as { capabilities: Record<string, { enabled: boolean; approval?: string }> })
      .capabilities;
    expect(beforeCaps["shell.localExec"].enabled).toBe(false);
    expect(afterCaps["shell.localExec"]).toEqual({
      enabled: true,
      approval: "allow",
    });
  });

  it("treats an identical patch as a no-op", () => {
    const before = loadDefaultSettings(workspace);
    const after = applySettingsPatch(
      before,
      { capabilities: { "shell.localExec": { enabled: false } } },
      workspace
    );
    const digest = buildSettingsChangeDigest(before, after);
    expect(digest.changed).toBe(false);
    expect(digest.fields).toEqual([]);
    expect(digest.beforeSha256).toBe(digest.afterSha256);
  });

  it("redacts tokens and configured secrets from before/after snapshots", () => {
    const gatewayToken = "gateway-secret-token-value";
    const githubToken = "ghp_abcdefghijklmnopqrstuvwxyz1234";
    const before = loadDefaultSettings(workspace);
    const after = applySettingsPatch(
      before,
      {
        network: { allowlist: [`example.test/${githubToken}`] },
        blockedPathPatterns: [...before.blockedPathPatterns, gatewayToken],
        regulatory: {
          validatedSources: [
            {
              id: "SRC-101",
              title: "Fixture source",
              uri: `https://sources.example.test/?token=${gatewayToken}`,
              approvedBy: "operator",
              approvedAt: "2026-12-21T00:00:00.000Z",
            },
          ],
        },
      },
      workspace
    );

    const digest = buildSettingsChangeDigest(before, after, [gatewayToken]);
    const reason = formatSettingsChangedReason(digest);
    expect(reason).not.toContain(githubToken);
    expect(reason).not.toContain(gatewayToken);
    expect(reason).toContain("[REDACTED]");

    const snapshot = redactSettingsSnapshot(after, [gatewayToken]);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain(githubToken);
    expect(serialized).not.toContain(gatewayToken);
  });
});

describe("commitAuditedSettingsChange", () => {
  it("appends SETTINGS_CHANGED and persists when settings actually change", () => {
    const store = new SettingsStore(workspace);
    const audit = new AuditLog(path.join(workspace, "audit.db"));
    const before = store.loadSync();
    const after = applySettingsPatch(
      before,
      { regulatory: { enabled: true } },
      workspace
    );

    const result = commitAuditedSettingsChange({
      audit,
      persist: (next) => store.saveSync(next),
      before,
      after,
      toolName: "settings.update",
    });

    expect(result.changed).toBe(true);
    expect(store.loadSync().regulatory.enabled).toBe(true);
    const events = audit.tail(10);
    expect(events).toHaveLength(1);
    expect(events[0].code).toBe(SETTINGS_CHANGED_CODE);
    expect(events[0].toolName).toBe("settings.update");
    expect(events[0].reason).toContain("Regulatory Mode off -> on");
    expect(events[0].reason).toContain(result.digest.afterSha256);
    expect(audit.verifyChain()).toEqual({ ok: true, count: 1 });
    audit.close();
  });

  it("does not append or persist a no-op settings write", () => {
    const store = new SettingsStore(workspace);
    const audit = new AuditLog(path.join(workspace, "audit.db"));
    const before = store.loadSync();
    store.saveSync(before);
    const after = applySettingsPatch(
      before,
      { network: { allowlist: [] } },
      workspace
    );

    let persisted = false;
    const result = commitAuditedSettingsChange({
      audit,
      persist: () => {
        persisted = true;
      },
      before,
      after,
      toolName: "settings.update",
    });

    expect(result.changed).toBe(false);
    expect(persisted).toBe(false);
    expect(audit.tail(10)).toHaveLength(0);
    expect(audit.verifyChain()).toEqual({ ok: true, count: 0 });
    audit.close();
  });

  it("fails closed: persist is skipped when the audit append throws", () => {
    const before = loadDefaultSettings(workspace);
    const after = applySettingsPatch(
      before,
      { capabilities: { "filesystem.readWorkspace": { enabled: true } } },
      workspace
    );
    let persisted = false;
    expect(() =>
      commitAuditedSettingsChange({
        audit: {
          append() {
            throw new Error("audit disk full");
          },
        },
        persist: () => {
          persisted = true;
        },
        before,
        after,
        toolName: "settings.setCapability",
      })
    ).toThrow(/audit disk full/);
    expect(persisted).toBe(false);
  });

  it("keeps verifyChain intact across interleaved tool and settings events", async () => {
    const audit = new AuditLog(path.join(workspace, "audit.db"));
    audit.append({
      sessionId: "s1",
      agentId: "primary",
      toolName: "fs_read",
      hookId: "pipeline",
      outcome: "allow",
    });

    const before = loadDefaultSettings(workspace);
    const after = applySettingsPatch(
      before,
      { capabilities: { "shell.localExec": { enabled: true } } },
      workspace
    );
    commitAuditedSettingsChange({
      audit,
      persist: () => undefined,
      before,
      after,
      toolName: "settings.setCapability",
    });

    audit.append({
      sessionId: "s1",
      agentId: "primary",
      toolName: "shell_exec",
      hookId: "builtin.capability-gate",
      outcome: "block",
      code: "CAPABILITY_DISABLED",
      reason: "off",
    });

    expect(audit.verifyChain()).toEqual({ ok: true, count: 3 });
    const codes = audit.tail(10).map((event) => event.code);
    expect(codes).toContain(SETTINGS_CHANGED_CODE);
    audit.close();
  });
});
