import { sha256Hex, type SourceChunk } from "./types.js";

export interface ChunkOptions {
  /** Soft cap on chunk length in characters. */
  maxChars?: number;
}

interface HeadingEntry {
  level: number;
  title: string;
}

const HEADING_REGEX = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

function locationLabel(
  headings: readonly HeadingEntry[],
  startLine: number,
  endLine: number
): string {
  const range = startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`;
  if (headings.length === 0) return range;
  const path = headings.map((h) => h.title).join(" > ");
  return `section: ${path} (${range})`;
}

/**
 * Splits a document into paragraph chunks, tracking Markdown heading paths
 * and 1-based line ranges so every passage carries a stable location.
 */
export function chunkDocument(raw: string, options: ChunkOptions = {}): SourceChunk[] {
  const maxChars = Math.max(200, options.maxChars ?? 1200);
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const chunks: SourceChunk[] = [];
  const headings: HeadingEntry[] = [];

  let buffer: string[] = [];
  let bufferStart = 1;
  let bufferEnd = 0;

  const flush = (): void => {
    const text = buffer.join("\n").trim();
    if (text.length > 0) {
      chunks.push({
        chunkId: 0,
        sourceId: "",
        chunkIndex: chunks.length,
        location: locationLabel(headings, bufferStart, Math.max(bufferEnd, bufferStart)),
        text,
        sha256: sha256Hex(text),
      });
    }
    buffer = [];
    bufferEnd = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const line = lines[i];
    const heading = HEADING_REGEX.exec(line);

    if (heading) {
      flush();
      const level = heading[1].length;
      const title = heading[2].trim();
      while (headings.length > 0 && headings[headings.length - 1].level >= level) {
        headings.pop();
      }
      headings.push({ level, title });
      // Start the new chunk with the heading line for context.
      buffer.push(line);
      bufferStart = lineNumber;
      bufferEnd = lineNumber;
      continue;
    }

    if (buffer.length > 0 && line.trim().length > 0 && buffer.join("\n").length + line.length > maxChars) {
      flush();
      bufferStart = lineNumber;
    }

    if (buffer.length === 0 && line.trim().length === 0) continue;

    if (buffer.length === 0) bufferStart = lineNumber;
    buffer.push(line);
    if (line.trim().length > 0) bufferEnd = lineNumber;
  }

  flush();
  return chunks;
}
