import { useSyncExternalStore } from "react";

export type ThemePreference = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

export const THEME_STORAGE_KEY = "vanta-prime.theme";
export const LIGHT_SCHEME_QUERY = "(prefers-color-scheme: light)";

export const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
];

/** Anything unknown, including nothing saved, follows the system. */
export function parseThemePreference(value: string | null | undefined): ThemePreference {
  return value === "dark" || value === "light" ? value : "system";
}

export function resolveTheme(preference: ThemePreference, systemIsLight: boolean): ResolvedTheme {
  if (preference !== "system") return preference;
  return systemIsLight ? "light" : "dark";
}

export interface ThemeEnvironment {
  /** Null when the browser blocks storage; the choice then lasts until reload. */
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  systemScheme: {
    readonly matches: boolean;
    addEventListener(type: "change", listener: () => void): void;
  };
  apply: (theme: ResolvedTheme) => void;
}

export interface ThemeController {
  get: () => ThemePreference;
  set: (preference: ThemePreference) => void;
  /** Reads storage again, after another tab changed it. */
  reload: () => void;
  subscribe: (listener: () => void) => () => void;
}

export function createThemeController(env: ThemeEnvironment): ThemeController {
  const listeners = new Set<() => void>();
  const read = (): ThemePreference => {
    try {
      return parseThemePreference(env.storage?.getItem(THEME_STORAGE_KEY));
    } catch {
      return "system";
    }
  };
  let preference = read();
  const apply = (): void => env.apply(resolveTheme(preference, env.systemScheme.matches));
  const change = (next: ThemePreference): void => {
    preference = next;
    apply();
    for (const listener of listeners) listener();
  };
  env.systemScheme.addEventListener("change", () => {
    if (preference === "system") apply();
  });
  apply();
  return {
    get: () => preference,
    set: (next) => {
      try {
        env.storage?.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // The theme still changes for this visit.
      }
      change(next);
    },
    reload: () => change(read()),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

let controller: ThemeController | null = null;

function localStorageOrNull(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The page has one theme, so it has one controller. */
export function themeController(): ThemeController {
  if (!controller) {
    const created = createThemeController({
      storage: localStorageOrNull(),
      systemScheme: window.matchMedia(LIGHT_SCHEME_QUERY),
      apply: (theme) => document.documentElement.setAttribute("data-theme", theme),
    });
    window.addEventListener("storage", (event) => {
      // A null key means another tab cleared all storage.
      if (event.key === THEME_STORAGE_KEY || event.key === null) created.reload();
    });
    controller = created;
  }
  return controller;
}

export function useTheme(): [ThemePreference, (preference: ThemePreference) => void] {
  const theme = themeController();
  return [useSyncExternalStore(theme.subscribe, theme.get), theme.set];
}

export const surfaceRoles = ["bg", "navigation", "surface", "raised", "fill", "composer"] as const;
export type SurfaceRole = (typeof surfaceRoles)[number];
