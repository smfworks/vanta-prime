import type { BrowserAutomation, LocalBackend } from "@vanta-prime/backends";
import type { AgentRuntime } from "@vanta-prime/runtime";

const MAX_OUTPUT_CHARS = 100_000;

function requireString(
  args: Record<string, unknown>,
  key: string
): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Argument '${key}' must be a non-empty string.`);
  }
  return value;
}

function capOutput(value: string): string {
  if (value.length <= MAX_OUTPUT_CHARS) return value;
  return `${value.slice(0, MAX_OUTPUT_CHARS)}\n… output truncated`;
}

/**
 * Registers the core local tools on the runtime served by the gateway. Each
 * tool carries its required capability key; AgentRuntime's policy pipeline
 * blocks it when OFF, asks the operator when enabled in ask mode, and redacts
 * output before returning it to the model.
 */
export function registerCoreTools(
  runtime: AgentRuntime,
  localBackend: LocalBackend,
  browserAutomation: BrowserAutomation
): void {
  runtime.registerTool({
    name: "fs_read",
    description: "Read a UTF-8 text file inside the workspace.",
    requiredCapability: "filesystem.readWorkspace",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
      },
      required: ["path"],
    },
    async execute(args) {
      const relPath = requireString(args, "path");
      return capOutput(await localBackend.readFile(relPath));
    },
  });

  runtime.registerTool({
    name: "fs_write",
    description: "Write UTF-8 text to a file inside the workspace.",
    requiredCapability: "filesystem.writeWorkspace",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        content: { type: "string", description: "Complete file content." },
      },
      required: ["path", "content"],
    },
    async execute(args) {
      const relPath = requireString(args, "path");
      const content = typeof args.content === "string" ? args.content : "";
      await localBackend.writeFile(relPath, content);
      return JSON.stringify({
        written: true,
        path: relPath,
        bytes: Buffer.byteLength(content, "utf8"),
      });
    },
  });

  runtime.registerTool({
    name: "fs_delete",
    description:
      "Delete one regular file inside the workspace. Does not delete directories or follow symlinks.",
    requiredCapability: "filesystem.deleteWorkspace",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
      },
      required: ["path"],
    },
    async execute(args) {
      const relPath = requireString(args, "path");
      await localBackend.deleteFile(relPath);
      return JSON.stringify({ deleted: true, path: relPath });
    },
  });

  runtime.registerTool({
    name: "shell_exec",
    description: "Run a shell command in the workspace.",
    requiredCapability: "shell.localExec",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run." },
        cwd: { type: "string", description: "Workspace-relative working directory." },
        timeoutMs: { type: "number", description: "Timeout in milliseconds." },
      },
      required: ["command"],
    },
    async execute(args) {
      const command = requireString(args, "command");
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      const requested =
        typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? args.timeoutMs
          : 30_000;
      const timeoutMs = Math.min(60_000, Math.max(100, Math.trunc(requested)));
      const result = await localBackend.exec(command, { cwd, timeoutMs });
      return JSON.stringify(result);
    },
  });

  runtime.registerTool({
    name: "browser_navigate",
    description:
      "Navigate an isolated Chromium page to an allowlisted HTTP/HTTPS URL and return a capped text excerpt.",
    requiredCapability: "browser.automation",
    requiredCapabilities: ["browser.automation", "network.outboundHttp"],
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Allowlisted HTTP or HTTPS URL." },
      },
      required: ["url"],
    },
    async execute(args, ctx) {
      const url = requireString(args, "url");
      const page = await browserAutomation.navigate(ctx.sessionId, url);
      return JSON.stringify(page);
    },
  });

  runtime.registerTool({
    name: "browser_click",
    description: "Click an element by CSS selector in the active browser page.",
    requiredCapability: "browser.automation",
    requiredCapabilities: ["browser.automation", "network.outboundHttp"],
    parameters: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS selector for the element to click." },
      },
      required: ["selector"],
    },
    async execute(args, ctx) {
      const selector = requireString(args, "selector");
      return JSON.stringify(await browserAutomation.click(ctx.sessionId, selector));
    },
  });

  runtime.registerTool({
    name: "browser_type",
    description: "Fill a CSS-selected form field with text in the active browser page.",
    requiredCapability: "browser.automation",
    requiredCapabilities: ["browser.automation", "network.outboundHttp"],
    parameters: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS selector for the form field." },
        text: { type: "string", description: "Text to enter (max 4000 characters)." },
      },
      required: ["selector", "text"],
    },
    async execute(args, ctx) {
      const selector = requireString(args, "selector");
      const text = typeof args.text === "string" ? args.text : "";
      return JSON.stringify(await browserAutomation.type(ctx.sessionId, selector, text));
    },
  });

  runtime.registerTool({
    name: "browser_page_text",
    description: "Return a capped text excerpt from the active browser page.",
    requiredCapability: "browser.automation",
    requiredCapabilities: ["browser.automation", "network.outboundHttp"],
    parameters: { type: "object", properties: {} },
    async execute(_args, ctx) {
      return JSON.stringify(await browserAutomation.pageText(ctx.sessionId));
    },
  });

  runtime.registerTool({
    name: "browser_screenshot",
    description:
      "Save a PNG screenshot of the active browser page into the workspace (max 2 MB).",
    requiredCapability: "browser.automation",
    requiredCapabilities: [
      "browser.automation",
      "network.outboundHttp",
      "filesystem.writeWorkspace",
    ],
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative PNG output path." },
      },
      required: ["path"],
    },
    async execute(args, ctx) {
      const relPath = requireString(args, "path");
      const bytes = await browserAutomation.screenshot(ctx.sessionId);
      await localBackend.writeBytes(relPath, bytes);
      return JSON.stringify({
        saved: true,
        path: relPath,
        bytes: bytes.byteLength,
        width: 1280,
        height: 720,
      });
    },
  });

  runtime.registerTool({
    name: "web_fetch",
    description: "Fetch an HTTP or HTTPS URL and return its response body as text.",
    requiredCapability: "network.outboundHttp",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "HTTP or HTTPS URL to fetch." },
      },
      required: ["url"],
    },
    async execute(args) {
      const rawUrl = requireString(args, "url");
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        throw new Error("url must be a valid HTTP or HTTPS URL.");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("Only http and https URLs are supported.");
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          redirect: "follow",
        });
        const text = await response.text();
        return JSON.stringify({
          status: response.status,
          contentType: response.headers.get("content-type"),
          body: capOutput(text),
          truncated: text.length > MAX_OUTPUT_CHARS,
        });
      } finally {
        clearTimeout(timer);
      }
    },
  });
}
