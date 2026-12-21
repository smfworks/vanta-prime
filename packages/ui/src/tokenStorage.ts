export const OPERATOR_TOKEN_KEY = "vp_gateway_token";

export interface TokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function clearLegacyLocalStorageToken(local: TokenStorage): void {
  try {
    local.removeItem(OPERATOR_TOKEN_KEY);
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
}

export function readOperatorToken(options: {
  session: TokenStorage;
  local: TokenStorage;
  search?: string;
}): string {
  clearLegacyLocalStorageToken(options.local);
  const fromUrl = new URLSearchParams(options.search ?? "").get("token")?.trim();
  if (fromUrl) {
    writeOperatorToken(options.session, fromUrl);
    return fromUrl;
  }
  try {
    return options.session.getItem(OPERATOR_TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeOperatorToken(session: TokenStorage, token: string): void {
  try {
    session.setItem(OPERATOR_TOKEN_KEY, token);
  } catch {
    // ignore
  }
}

export function clearOperatorToken(options: {
  session: TokenStorage;
  local: TokenStorage;
}): void {
  try {
    options.session.removeItem(OPERATOR_TOKEN_KEY);
  } catch {
    // ignore
  }
  clearLegacyLocalStorageToken(options.local);
}

export function browserTokenStorage(): {
  session: TokenStorage;
  local: TokenStorage;
} {
  return {
    session: window.sessionStorage,
    local: window.localStorage,
  };
}
