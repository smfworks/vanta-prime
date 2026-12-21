import path from "node:path";
import { fileURLToPath } from "node:url";

export const BUNDLED_MEDIA_PLUGIN_ID = "vanta.media";

export function bundledMediaPluginDir(): string {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "bundled",
    "vanta.media"
  );
}
