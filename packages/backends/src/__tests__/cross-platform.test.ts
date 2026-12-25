import { describe, expect, it } from "vitest";
import { buildLocalExecEnv, resolveLocalShell } from "../implementations.js";

describe("cross-platform local shell helpers", () => {
  it("selects /bin/sh -c on Linux and macOS", () => {
    expect(resolveLocalShell("echo hi", "linux", {})).toEqual({
      file: "/bin/sh",
      args: ["-c", "echo hi"],
    });
    expect(resolveLocalShell("echo hi", "darwin", {})).toEqual({
      file: "/bin/sh",
      args: ["-c", "echo hi"],
    });
  });

  it("selects ComSpec or cmd.exe with /d /s /c on Windows", () => {
    expect(
      resolveLocalShell("echo hi", "win32", {
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
      })
    ).toEqual({
      file: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", '"echo hi"'],
      windowsVerbatimArguments: true,
    });
    expect(resolveLocalShell("echo hi", "win32", {})).toEqual({
      file: "cmd.exe",
      args: ["/d", "/s", "/c", '"echo hi"'],
      windowsVerbatimArguments: true,
    });
  });

  it("builds a stripped env on POSIX and preserves required Windows system vars", () => {
    const posixEnv = buildLocalExecEnv(
      { EXTRA: "1" },
      "linux",
      { PATH: "/usr/bin", SECRET_TOKEN: "nope" }
    );
    expect(posixEnv).toEqual({ PATH: "/usr/bin", EXTRA: "1" });
    expect(posixEnv.SECRET_TOKEN).toBeUndefined();

    const winEnv = buildLocalExecEnv(
      { EXTRA: "2" },
      "win32",
      {
        Path: "C:\\Windows\\System32",
        SystemRoot: "C:\\Windows",
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
        TEMP: "C:\\Temp",
        SECRET_TOKEN: "nope",
      }
    );
    expect(winEnv).toEqual({
      PATH: "C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      TEMP: "C:\\Temp",
      EXTRA: "2",
    });
    expect(winEnv.SECRET_TOKEN).toBeUndefined();
  });
});
