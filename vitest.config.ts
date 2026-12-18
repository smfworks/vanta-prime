import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@vanta-prime/policy": path.join(root, "packages/policy/src/index.ts"),
      "@vanta-prime/gateway": path.join(root, "packages/gateway/src/server.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["packages/**/src/__tests__/**/*.test.ts"],
  },
});
