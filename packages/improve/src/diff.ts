const DIFF_PREVIEW_MAX = 8000;

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\n$/, "").split("\n");
}

/**
 * Compact unified diff used by operator views. Secrets should already be
 * scrubbed by the caller before this helper runs.
 */
export function unifiedDiffPreview(
  relPath: string,
  before: string | null,
  after: string
): string {
  const a = splitLines(before ?? "");
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }

  const context = 3;
  const fromA = Math.max(0, start - context);
  const toA = Math.min(a.length, endA + context + 1);
  const fromB = Math.max(0, start - context);
  const toB = Math.min(b.length, endB + context + 1);

  const lines: string[] = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${fromA + 1},${Math.max(1, toA - fromA)} +${fromB + 1},${Math.max(1, toB - fromB)} @@`,
  ];
  for (let i = fromA; i < start; i += 1) lines.push(` ${a[i]}`);
  for (let i = start; i <= endA; i += 1) lines.push(`-${a[i]}`);
  for (let i = start; i <= endB; i += 1) lines.push(`+${b[i]}`);
  const tailLen = Math.min(context, a.length - 1 - endA, b.length - 1 - endB);
  for (let i = 1; i <= tailLen; i += 1) {
    lines.push(` ${a[endA + i]}`);
  }

  let diff = lines.join("\n");
  if (diff.length > DIFF_PREVIEW_MAX) {
    diff = `${diff.slice(0, DIFF_PREVIEW_MAX)}\n… diff truncated`;
  }
  return diff;
}
