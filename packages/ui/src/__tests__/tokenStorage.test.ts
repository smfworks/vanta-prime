import { describe, expect, it, vi } from "vitest";
import {
  OPERATOR_TOKEN_KEY,
  clearOperatorToken,
  readOperatorToken,
  stripTokenFromUrl,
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

  it("reports a token in the URL so the caller can remove it", () => {
    const onUrlToken = vi.fn();
    const stores = { session: memoryStorage(), local: memoryStorage(), onUrlToken };
    readOperatorToken({ ...stores, search: "?theme=dark" });
    expect(onUrlToken).not.toHaveBeenCalled();
    readOperatorToken({ ...stores, search: "?token=" });
    readOperatorToken({ ...stores, search: "?token=vanta-test-token-url-0123456789" });
    expect(onUrlToken).toHaveBeenCalledTimes(2);
  });

  it("strips only the token from the URL and keeps the route", () => {
    const replaceState = vi.fn();
    const history = { state: { kept: true }, replaceState };
    stripTokenFromUrl({
      location: { pathname: "/app", search: "?a=1&token=secret&b=2", hash: "#/activity/audit" },
      history,
    });
    expect(replaceState).toHaveBeenLastCalledWith(
      { kept: true },
      "",
      "/app?a=1&b=2#/activity/audit"
    );
    stripTokenFromUrl({ location: { pathname: "/", search: "?token=secret", hash: "" }, history });
    expect(replaceState).toHaveBeenLastCalledWith({ kept: true }, "", "/");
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
