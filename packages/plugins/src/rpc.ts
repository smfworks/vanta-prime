import { PluginError } from "./errors.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

export interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: number;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: number | null;
  error: { code: number; message: string; data?: unknown };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export function encodeJsonRpc(message: JsonRpcRequest | JsonRpcResponse): string {
  return `${JSON.stringify(message)}\n`;
}

export function parseJsonRpcLine(line: string): JsonRpcRequest | JsonRpcResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line) as unknown;
  } catch {
    throw new PluginError(
      "PLUGIN_HOST_PROTOCOL",
      "Plugin host received a malformed JSON-RPC frame."
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PluginError(
      "PLUGIN_HOST_PROTOCOL",
      "Plugin host received a non-object JSON-RPC frame."
    );
  }
  const message = parsed as Record<string, unknown>;
  if (message.jsonrpc !== "2.0") {
    throw new PluginError(
      "PLUGIN_HOST_PROTOCOL",
      "Plugin host received a frame that is not JSON-RPC 2.0."
    );
  }
  return parsed as JsonRpcRequest | JsonRpcResponse;
}

export function isJsonRpcResponse(
  message: JsonRpcRequest | JsonRpcResponse
): message is JsonRpcResponse {
  return "result" in message || "error" in message;
}

export class NdjsonFramer {
  private buffer = "";
  private readonly maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  push(chunk: string): string[] {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, "utf8") > this.maxBytes && !this.buffer.includes("\n")) {
      this.buffer = "";
      throw new PluginError(
        "PLUGIN_PAYLOAD_TOO_LARGE",
        `Plugin host frame exceeded the ${this.maxBytes}-byte limit.`
      );
    }
    const lines: string[] = [];
    while (true) {
      const index = this.buffer.indexOf("\n");
      if (index < 0) break;
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      if (Buffer.byteLength(line, "utf8") > this.maxBytes) {
        this.buffer = "";
        throw new PluginError(
          "PLUGIN_PAYLOAD_TOO_LARGE",
          `Plugin host frame exceeded the ${this.maxBytes}-byte limit.`
        );
      }
      if (line.trim().length === 0) continue;
      lines.push(line);
    }
    if (Buffer.byteLength(this.buffer, "utf8") > this.maxBytes) {
      this.buffer = "";
      throw new PluginError(
        "PLUGIN_PAYLOAD_TOO_LARGE",
        `Plugin host frame exceeded the ${this.maxBytes}-byte limit.`
      );
    }
    return lines;
  }
}
