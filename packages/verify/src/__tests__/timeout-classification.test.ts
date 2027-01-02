import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { VerificationTimeoutError, classifyFailure } from "../index.js";

function codedError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

describe("structured timeout classification", () => {
  it("does not classify a missing file named deadline.txt as a timeout", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-timeout-"));
    try {
      let caught: unknown;
      try {
        fs.readFileSync(path.join(dir, "deadline.txt"));
      } catch (err) {
        caught = err;
      }
      const err = caught as Error;
      expect(classifyFailure(err)).toBe("bad_input");
      expect(classifyFailure({ name: err.name, message: err.message, error: err })).toBe(
        "bad_input"
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores timeout wording that only appears in free text", () => {
    for (const text of [
      "File not found: deadline.txt",
      "File not found: timed_out.log",
      "File not found: timed out.md",
      "File not found: AbortError.txt",
      "File not found: this operation was aborted.txt",
    ]) {
      expect(classifyFailure(text)).toBe("bad_input");
      expect(classifyFailure(new Error(text))).toBe("bad_input");
      expect(classifyFailure({ status: "VERIFY_FAIL", reasons: [text] })).toBe("bad_input");
    }
  });

  it("classifies structured timeout signals carried on the error object", () => {
    const wrap = (error: Error) => ({ name: error.name, message: error.message, error });
    for (const error of [
      codedError("socket failure", "ETIMEDOUT"),
      codedError("stopped", "DEADLINE_EXCEEDED"),
      codedError("host stopped", "PLUGIN_HOST_TIMEOUT"),
      Object.assign(new Error("stopped"), { timedOut: true }),
      new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      new VerificationTimeoutError("check stopped"),
      new TypeError("fetch failed", { cause: codedError("connect", "UND_ERR_CONNECT_TIMEOUT") }),
    ]) {
      expect(classifyFailure(error)).toBe("timeout");
      expect(classifyFailure(wrap(error))).toBe("timeout");
    }
    expect(classifyFailure({ error: { code: "ETIMEDOUT", message: "x" } })).toBe("timeout");
  });
});
