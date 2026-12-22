export type DiffLineKind = "add" | "remove" | "context" | "hunk" | "meta";

export interface DiffLine {
  kind: DiffLineKind;
  /** The line without its leading +, - or space marker. */
  text: string;
}

/** Reads a unified diff. File headers only count before a hunk starts. */
export function parseDiff(diff: string): DiffLine[] {
  let inHunk = false;
  return diff
    .replace(/\r\n/g, "\n")
    .replace(/\n$/, "")
    .split("\n")
    .map((line): DiffLine => {
      if (line.startsWith("diff --git ")) inHunk = false;
      if (line.startsWith("@@ ")) {
        inHunk = true;
        return { kind: "hunk", text: line };
      }
      if (!inHunk) return { kind: "meta", text: line };
      // Inside a hunk, "--- x" is a removed line that starts with "-- x".
      if (line.startsWith("+")) return { kind: "add", text: line.slice(1) };
      if (line.startsWith("-")) return { kind: "remove", text: line.slice(1) };
      if (line.startsWith(" ") || line === "") return { kind: "context", text: line.slice(1) };
      return { kind: "meta", text: line };
    });
}

export function diffStats(lines: readonly DiffLine[]): { added: number; removed: number } {
  return {
    added: lines.filter((line) => line.kind === "add").length,
    removed: lines.filter((line) => line.kind === "remove").length,
  };
}
