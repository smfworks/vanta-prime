import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@vanta-prime/agents": path.join(root, "packages/agents/src/index.ts"),
      "@vanta-prime/policy": path.join(root, "packages/policy/src/index.ts"),
      "@vanta-prime/gateway": path.join(root, "packages/gateway/src/server.ts"),
      "@vanta-prime/sources": path.join(root, "packages/sources/src/index.ts"),
      "@vanta-prime/runtime": path.join(root, "packages/runtime/src/index.ts"),
      "@vanta-prime/skills": path.join(root, "packages/skills/src/index.ts"),
      "@vanta-prime/media": path.join(root, "packages/media/src/index.ts"),
      "@vanta-prime/channels": path.join(root, "packages/channels/src/index.ts"),
      "@vanta-prime/memory": path.join(root, "packages/memory/src/index.ts"),
      "@vanta-prime/observability": path.join(root, "packages/observability/src/index.ts"),
      "@vanta-prime/improve": path.join(root, "packages/improve/src/index.ts"),
      "@vanta-prime/backends": path.join(root, "packages/backends/src/index.ts"),
      "@vanta-prime/scheduler": path.join(root, "packages/scheduler/src/index.ts"),
      "@vanta-prime/verify": path.join(root, "packages/verify/src/index.ts"),
      "@vanta-prime/persistent": path.join(root, "packages/persistent/src/index.ts"),
      "@vanta-prime/workflows": path.join(root, "packages/workflows/src/index.ts"),
      "@vanta-prime/vcs": path.join(root, "packages/vcs/src/index.ts"),
      "@vanta-prime/plugins": path.join(root, "packages/plugins/src/index.ts"),
      "@vanta-prime/plugin-sdk/testing": path.join(root, "packages/plugin-sdk/src/testing.ts"),
      "@vanta-prime/plugin-sdk": path.join(root, "packages/plugin-sdk/src/index.ts"),
      "@vanta-prime/create-vanta-plugin": path.join(
        root,
        "packages/create-vanta-plugin/src/index.ts"
      ),
    },
  },
  test: {
    environment: "node",
    include: ["packages/**/src/__tests__/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
