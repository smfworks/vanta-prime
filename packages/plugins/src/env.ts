import { PluginError } from "./errors.js";

export const PLUGIN_ENV_ALLOWLIST = [
  "PATH",
  "NODE_ENV",
  "HOME",
  "VANTA_PLUGIN_ID",
  "VANTA_PLUGIN_API_VERSION",
] as const;

export const ALWAYS_STRIPPED_ENV = [
  "VANTA_GATEWAY_TOKEN",
  "VANTA_LLM_API_KEY",
  "OPENAI_API_KEY",
  "XAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "NPM_TOKEN",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SESSION_TOKEN",
] as const;

const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

export type SecretResolver = (
  name: string
) => string | undefined | Promise<string | undefined>;

export function defaultSecretResolver(name: string): string | undefined {
  const value = process.env[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export async function buildPluginProcessEnv(input: {
  pluginId: string;
  apiVersion: string;
  homeDir: string;
  grantedSecrets: readonly string[];
  resolveSecret?: SecretResolver;
}): Promise<Record<string, string>> {
  const env: Record<string, string> = {
    PATH: process.env.PATH && process.env.PATH.length > 0 ? process.env.PATH : "/usr/bin:/bin",
    NODE_ENV: process.env.NODE_ENV && process.env.NODE_ENV.length > 0 ? process.env.NODE_ENV : "production",
    HOME: input.homeDir,
    VANTA_PLUGIN_ID: input.pluginId,
    VANTA_PLUGIN_API_VERSION: input.apiVersion,
  };

  const resolve = input.resolveSecret ?? defaultSecretResolver;
  const granted = [...new Set(input.grantedSecrets.map((name) => name.trim()).filter(Boolean))];
  for (const name of granted) {
    if (!SECRET_NAME_RE.test(name)) {
      throw new PluginError(
        "PLUGIN_PERMISSION_DENIED",
        `Granted secret name '${name}' is not a valid environment variable name.`
      );
    }
    if ((ALWAYS_STRIPPED_ENV as readonly string[]).includes(name)) {
      continue;
    }
    if ((PLUGIN_ENV_ALLOWLIST as readonly string[]).includes(name)) {
      continue;
    }
    const value = await resolve(name);
    if (typeof value === "string" && value.length > 0) {
      env[name] = value;
    }
  }
  return env;
}

export function envContainsForbiddenSecrets(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  grantedSecrets: readonly string[]
): string[] {
  const granted = new Set(grantedSecrets);
  return Object.keys(env).filter((key) => {
    if ((PLUGIN_ENV_ALLOWLIST as readonly string[]).includes(key)) return false;
    if (granted.has(key) && !(ALWAYS_STRIPPED_ENV as readonly string[]).includes(key)) {
      return false;
    }
    return true;
  });
}
