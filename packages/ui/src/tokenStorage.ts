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
  /** Called whenever the URL carries a token, so the caller can remove it. */
  onUrlToken?: () => void;
}): string {
  clearLegacyLocalStorageToken(options.local);
  const urlToken = new URLSearchParams(options.search ?? "").get("token");
  if (urlToken !== null) options.onUrlToken?.();
  const fromUrl = urlToken?.trim();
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

/**
 * Splits a launch token out of a URL fragment and returns the fragment that
 * remains. Accepts `#token=…` alone or combined with a hash route, such as
 * `#/chat?token=…`, `#/chat&token=…` or `#token=…&/chat`.
 */
export function splitFragmentToken(fragment: string): { token: string | null; hash: string } {
  const parameter = /(^|[?&#])token=([^&#]*)(&(?!\/))?/;
  let token: string | null = null;
  let rest = fragment.replace(/^#/, "");
  // Repeat, so that a duplicated parameter cannot leave a token behind.
  for (let match = parameter.exec(rest); match; match = parameter.exec(rest)) {
    const [found, before, raw, more] = match;
    let value = raw!;
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep a malformed value; the gateway will reject it.
    }
    token = token || value.trim();
    rest =
      rest.slice(0, match.index) + (more ? before : "") + rest.slice(match.index + found.length);
  }
  if (token === null) return { token, hash: fragment };
  rest = rest.replace(/^[&#]+/, "");
  return { token, hash: rest ? `#${rest}` : "" };
}

/**
 * Moves a fragment token into this tab's session storage and removes it from
 * the address bar and the current history entry. Run it before any routing,
 * because the router would otherwise read the token as a route. Returns true
 * when a token was stored.
 */
export function takeFragmentToken(
  target: {
    location: Pick<Location, "pathname" | "search" | "hash">;
    history: Pick<History, "state" | "replaceState">;
  },
  session: TokenStorage
): boolean {
  const { token, hash } = splitFragmentToken(target.location.hash);
  if (token === null) return false;
  const { pathname, search } = target.location;
  target.history.replaceState(target.history.state, "", `${pathname}${search}${hash}`);
  if (!token) return false;
  writeOperatorToken(session, token);
  return true;
}

/** Removes ?token= from the address bar and the current history entry. */
export function stripTokenFromUrl(target: {
  location: Pick<Location, "pathname" | "search" | "hash">;
  history: Pick<History, "state" | "replaceState">;
}): void {
  const { pathname, search, hash } = target.location;
  const params = new URLSearchParams(search);
  params.delete("token");
  const rest = params.toString();
  target.history.replaceState(
    target.history.state,
    "",
    `${pathname}${rest ? `?${rest}` : ""}${hash}`
  );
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
