import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_ID_REGEX } from "@vanta-prime/plugins";
import { PLUGIN_SDK_RUNTIME_SOURCE } from "./runtimeTemplate.js";

export interface ScaffoldPluginOptions {
  dir: string;
  id?: string;
  name?: string;
  withHook?: boolean;
  withUi?: boolean;
}

export interface ScaffoldPluginResult {
  pluginDir: string;
  id: string;
  name: string;
  entry: string;
  integritySha256: string;
  files: string[];
}

function sha256Hex(contents: string): string {
  return crypto.createHash("sha256").update(contents).digest("hex");
}

function writeFile(filePath: string, contents: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

export function slugifyPluginId(input: string): string {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/g, "");
  const candidate = slug.length >= 2 ? slug : `plugin.${slug || "sample"}`;
  if (!PLUGIN_ID_REGEX.test(candidate)) {
    throw new Error(
      `Plugin id '${input}' is invalid. Use a dotted slug matching ${PLUGIN_ID_REGEX}.`
    );
  }
  return candidate;
}

function displayName(id: string, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim();
  return id
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ");
}

function toolNameFor(id: string): string {
  return `${id.replace(/[^a-z0-9]+/g, "_")}_echo`;
}

function renderMainSource(options: {
  toolName: string;
  withHook: boolean;
  withUi: boolean;
}): string {
  const hookImport = options.withHook ? ", definePolicyHook" : "";
  const uiImport = options.withUi ? ", defineUiPanel" : "";
  const hookBlock = options.withHook
    ? `
    definePolicyHook({
      id: "tighten-echo",
      onBeforeToolCall: ({ args }) => {
        if (String(args.text ?? "").includes("blocked")) {
          return { action: "block", reason: "Sample hook blocked a forbidden echo payload." };
        }
        return { action: "pass" };
      },
      onAfterToolCall: () => ({ action: "pass" }),
    }),`
    : "";
  const uiBlock = options.withUi
    ? `
    defineUiPanel({
      id: "status",
      title: "Status",
      entryHtml: "panel.html",
      allowedBridgeMethods: ["panel.ready", "panel.getMetadata"],
    }),`
    : "";

  return `import { definePlugin, defineTool${hookImport}${uiImport} } from "./sdk.mjs";

const plugin = definePlugin({
  health: () => ({ ok: true, details: { ready: true } }),
  tools: [
    defineTool({
      name: ${JSON.stringify(options.toolName)},
      description: "Echo a short text payload after property checks.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
      verify: [
        { name: "text-required", field: "text", assert: "required" },
        { name: "text-string", field: "text", assert: "string" },
        { name: "text-max", field: "text", assert: "maxLength", value: 64 },
      ],
      execute: (args) => "echo:" + String(args.text ?? ""),
    }),
  ],
  policyHooks: [${hookBlock}
  ],
  ui: [${uiBlock}
  ],
});

export default plugin;
export const activate = plugin.activate;
export const deactivate = plugin.deactivate;
export const health = plugin.health;
export const call = plugin.call;
`;
}

function renderMainJs(options: {
  toolName: string;
  withHook: boolean;
  withUi: boolean;
}): string {
  // Keep the generated entry aligned with src/main.ts so validate/install work immediately.
  return renderMainSource(options);
}

function renderReadme(options: {
  id: string;
  name: string;
  toolName: string;
}): string {
  return `# ${options.name}

Sample Vanta Prime plugin \`${options.id}\`.

## Validate, install, enable, and check health

From a Vanta Prime checkout or install:

\`\`\`bash
vanta plugins validate .
vanta plugins install .
vanta plugins enable ${options.id} --yes
vanta plugins health ${options.id}
\`\`\`

The sample tool is \`${options.toolName}\`. It declares verify property checks, so a passing call can proceed through policy and the Phase 1 verifier.

## Test

\`\`\`bash
pnpm install
pnpm test
\`\`\`

\`pnpm test\` uses \`@vanta-prime/plugin-sdk/testing\` to install the plugin into a temporary harness, invoke the sample tool, and tear the host down.

## Rebuild

\`\`\`bash
pnpm build
\`\`\`

\`pnpm build\` compiles \`src/main.ts\` to \`dist/main.js\`, copies the local SDK runtime, and refreshes \`integrity.sha256\` in \`vanta-plugin.json\`.
`;
}

function renderTestSource(toolName: string): string {
  return `import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createPluginTestHarness, verifierFixtures } from "@vanta-prime/plugin-sdk/testing";

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const harnesses = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.dispose();
  }
});

describe("scaffolded plugin", () => {
  it("passes verifier fixtures for the sample tool", () => {
    expect(
      verifierFixtures.evaluate(verifierFixtures.passing.checks, verifierFixtures.passing.args).passed
    ).toBe(true);
    expect(
      verifierFixtures.evaluate(verifierFixtures.failing.checks, verifierFixtures.failing.args).passed
    ).toBe(false);
  });

  it("installs, enables, and invokes the sample tool", async () => {
    const harness = await createPluginTestHarness();
    harnesses.push(harness);
    await harness.installAndEnable(pluginDir);
    const result = await harness.invokeTool(${JSON.stringify(toolName)}, { text: "hello" });
    expect(result.executed).toBe(true);
    expect(result.output).toBe("echo:hello");
    expect(result.verifier?.status).toBe("pass");
    const health = await harness.checkHealth();
    expect(health[0]?.ok).toBe(true);
  });
});
`;
}

function renderCopyRuntimeScript(): string {
  return `import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
fs.copyFileSync(path.join(root, "src/sdk.mjs"), path.join(root, "dist/sdk.mjs"));
`;
}

function renderUpdateIntegrityScript(): string {
  return `import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "vanta-plugin.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const entryPath = path.join(root, manifest.entry);
const sha256 = crypto.createHash("sha256").update(fs.readFileSync(entryPath)).digest("hex");
manifest.integrity = { sha256 };
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
`;
}

export function scaffoldPlugin(options: ScaffoldPluginOptions): ScaffoldPluginResult {
  const pluginDir = path.resolve(options.dir);
  if (fs.existsSync(pluginDir) && fs.readdirSync(pluginDir).length > 0) {
    throw new Error(`Target directory is not empty: ${pluginDir}`);
  }
  fs.mkdirSync(pluginDir, { recursive: true, mode: 0o700 });

  const id = slugifyPluginId(options.id ?? path.basename(pluginDir));
  const name = displayName(id, options.name);
  const withHook = options.withHook === true;
  const withUi = options.withUi === true;
  const toolName = toolNameFor(id);
  const entry = "dist/main.js";
  const mainSource = renderMainSource({ toolName, withHook, withUi });
  const mainJs = renderMainJs({ toolName, withHook, withUi });
  const integritySha256 = sha256Hex(mainJs);

  const contributes: Record<string, unknown> = {
    tools: [
      {
        name: toolName,
        description: "Echo a short text payload after property checks.",
      },
    ],
  };
  if (withHook) contributes.policyHooks = [{ id: "tighten-echo" }];
  if (withUi) {
    contributes.ui = [
      {
        id: "status",
        title: "Status",
        entryHtml: "panel.html",
        allowedBridgeMethods: ["panel.ready", "panel.getMetadata"],
      },
    ];
  }

  const files: Array<[string, string]> = [
    ["src/sdk.mjs", PLUGIN_SDK_RUNTIME_SOURCE],
    ["dist/sdk.mjs", PLUGIN_SDK_RUNTIME_SOURCE],
    ["src/main.ts", mainSource],
    ["dist/main.js", mainJs],
    [
      "package.json",
      `${JSON.stringify(
        {
          name: id,
          version: "0.1.0",
          private: true,
          type: "module",
          scripts: {
            build: "tsc -p tsconfig.json && node ./scripts/copy-runtime.mjs && node ./scripts/update-integrity.mjs",
            test: "vitest run",
          },
          devDependencies: {
            "@vanta-prime/plugin-sdk": "*",
            typescript: "^5.7.2",
            vitest: "^3.0.5",
          },
        },
        null,
        2
      )}\n`,
    ],
    [
      "tsconfig.json",
      `${JSON.stringify(
        {
          compilerOptions: {
            target: "ES2023",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            strict: false,
            outDir: "dist",
            rootDir: "src",
            skipLibCheck: true,
            allowJs: true,
            checkJs: false,
          },
          include: ["src/**/*"],
        },
        null,
        2
      )}\n`,
    ],
    [
      "vanta-plugin.json",
      `${JSON.stringify(
        {
          id,
          version: "0.1.0",
          vantaApi: "^1.0.0",
          entry,
          runtime: "process",
          contributes,
          permissions: {
            capabilities: [],
            network: [],
            secrets: [],
            filesystem: "none",
          },
          integrity: { sha256: integritySha256 },
        },
        null,
        2
      )}\n`,
    ],
    ["src/plugin.test.ts", renderTestSource(toolName)],
    ["scripts/copy-runtime.mjs", renderCopyRuntimeScript()],
    ["scripts/update-integrity.mjs", renderUpdateIntegrityScript()],
    ["README.md", renderReadme({ id, name, toolName })],
  ];

  if (withUi) {
    files.push([
      "panel.html",
      "<!doctype html><html><body><h1>Plugin status</h1><p>Sandboxed sample panel.</p></body></html>\n",
    ]);
  }

  for (const [relative, contents] of files) {
    writeFile(path.join(pluginDir, relative), contents);
  }

  return {
    pluginDir,
    id,
    name,
    entry,
    integritySha256,
    files: files.map(([relative]) => relative),
  };
}
