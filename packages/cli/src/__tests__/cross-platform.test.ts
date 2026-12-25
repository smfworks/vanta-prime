import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPermissions } from "../doctor.js";
import { ensureDir, HOME_DIR_MODE, layoutFor, writeSecretFile } from "../home.js";
import { resolveDemoRunner, resolveDemoScript } from "../improve.js";
import { buildTerminateSpec } from "../proc.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("CLI cross-platform helpers", () => {
  it("builds POSIX signal specs on Linux/macOS and taskkill tree specs on Windows", () => {
    expect(buildTerminateSpec(1234, { force: false, platform: "linux" })).toEqual({
      kind: "signal",
      signal: "SIGTERM",
    });
    expect(buildTerminateSpec(1234, { force: true, platform: "darwin" })).toEqual({
      kind: "signal",
      signal: "SIGKILL",
    });
    expect(buildTerminateSpec(1234, { force: false, platform: "win32" })).toEqual({
      kind: "taskkill",
      command: "taskkill",
      args: ["/PID", "1234", "/T", "/F"],
    });
  });

  it("selects platform-aware runners for .ps1, .cmd/.bat, and .sh demo scripts", () => {
    expect(resolveDemoRunner("run.ps1", "win32", {})).toEqual({
      command: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "run.ps1"],
    });
    expect(resolveDemoRunner("run.ps1", "darwin", {})).toEqual({
      command: "pwsh",
      args: ["-NoProfile", "-File", "run.ps1"],
    });
    expect(
      resolveDemoRunner("run.cmd", "win32", { ComSpec: "C:\\Windows\\System32\\cmd.exe" })
    ).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", "run.cmd"],
    });
    expect(resolveDemoRunner("run.sh", "linux", {})).toEqual({
      command: "bash",
      args: ["run.sh"],
    });
  });

  it("prefers native Windows demo scripts when present on win32", () => {
    const root = makeTempDir("vp-demo-root-");
    const demoDir = path.join(root, "demos", "d5-recursive-improvement");
    fs.mkdirSync(demoDir, { recursive: true });
    fs.writeFileSync(path.join(demoDir, "run.sh"), "#!/usr/bin/env bash\n");
    fs.writeFileSync(path.join(demoDir, "run.ps1"), "Write-Output ok\n");

    expect(resolveDemoScript(root, "linux")).toBe(path.join(demoDir, "run.sh"));
    expect(resolveDemoScript(root, "darwin")).toBe(path.join(demoDir, "run.sh"));
    expect(resolveDemoScript(root, "win32")).toBe(path.join(demoDir, "run.ps1"));
  });

  it("skips POSIX mode-bit checks in doctor on win32 while still checking presence", () => {
    const home = makeTempDir("vp-doctor-win32-");
    const layout = layoutFor(home);
    ensureDir(layout.home, HOME_DIR_MODE);
    ensureDir(layout.workspace, HOME_DIR_MODE);
    ensureDir(layout.dataDir, HOME_DIR_MODE);
    writeSecretFile(layout.tokenPath, "test-token\n");
    if (process.platform !== "win32") {
      fs.chmodSync(layout.tokenPath, 0o644);
    }

    const winResult = checkPermissions(layout, "win32");
    expect(winResult.status).toBe("pass");
    expect(winResult.summary).toMatch(/Windows/i);

    if (process.platform !== "win32") {
      const posixResult = checkPermissions(layout, "linux");
      expect(posixResult.status).toBe("fail");
      expect(posixResult.remediation).toMatch(/chmod 600/);
    }
  });
});
