import { describe, expect, it } from "vitest";
import {
  OPERATOR_TOKEN_KEY,
  clearOperatorToken,
  readOperatorToken,
  writeOperatorToken,
  type TokenStorage,
} from "../tokenStorage.js";

function memoryStorage(initial: Record<string, string> = {}): TokenStorage {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return data.has(key) ? data.get(key)! : null;
    },
    setItem(key, value) {
      data.set(key, value);
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

describe("operator token storage", () => {
  it("reads the session token and clears a legacy localStorage value", () => {
    const session = memoryStorage({
      [OPERATOR_TOKEN_KEY]: "vanta-test-token-session-012345",
    });
    const local = memoryStorage({
      [OPERATOR_TOKEN_KEY]: "vanta-test-token-legacy-012345",
    });
    expect(readOperatorToken({ session, local })).toBe(
      "vanta-test-token-session-012345"
    );
    expect(local.getItem(OPERATOR_TOKEN_KEY)).toBeNull();
  });

  it("stores a URL token in sessionStorage only", () => {
    const session = memoryStorage();
    const local = memoryStorage({
      [OPERATOR_TOKEN_KEY]: "vanta-test-token-legacy-012345",
    });
    expect(
      readOperatorToken({
        session,
        local,
        search: "?token=vanta-test-token-url-0123456789",
      })
    ).toBe("vanta-test-token-url-0123456789");
    expect(session.getItem(OPERATOR_TOKEN_KEY)).toBe(
      "vanta-test-token-url-0123456789"
    );
    expect(local.getItem(OPERATOR_TOKEN_KEY)).toBeNull();
  });

  it("clears session and legacy local tokens on sign-out", () => {
    const session = memoryStorage();
    const local = memoryStorage();
    writeOperatorToken(session, "vanta-test-token-session-012345");
    local.setItem(OPERATOR_TOKEN_KEY, "vanta-test-token-legacy-012345");
    clearOperatorToken({ session, local });
    expect(session.getItem(OPERATOR_TOKEN_KEY)).toBeNull();
    expect(local.getItem(OPERATOR_TOKEN_KEY)).toBeNull();
  });
});
