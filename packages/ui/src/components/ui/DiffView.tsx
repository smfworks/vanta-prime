import { useMemo } from "react";
import { revealHidden } from "../../approvalPreview.js";
import { diffStats, parseDiff, type DiffLineKind } from "../../diffLines.js";

const ROWS: Record<DiffLineKind, { marker: string; spoken: string; className: string }> = {
  add: {
    marker: "+",
    spoken: "Added: ",
    className: "border-vp-verified bg-vp-verified/10 text-vp-text",
  },
  remove: {
    marker: "-",
    spoken: "Removed: ",
    className: "border-vp-block bg-vp-block/10 text-vp-text",
  },
  context: { marker: "", spoken: "", className: "border-transparent text-vp-muted" },
  hunk: { marker: "", spoken: "", className: "border-transparent text-vp-electric" },
  meta: { marker: "", spoken: "", className: "border-transparent text-vp-muted" },
};

/** Marks every changed line with + or -, spoken text and an edge bar as well as colour. */
export function DiffView({
  diff,
  shown = diff,
  label,
}: {
  diff: string;
  /** The part to draw. The totals always describe the whole diff. */
  shown?: string;
  label: string;
}) {
  const stats = useMemo(() => diffStats(parseDiff(diff)), [diff]);
  const lines = useMemo(() => parseDiff(shown), [shown]);
  return (
    <div data-diff-view className="min-w-0">
      <p className="mb-1 text-xs text-vp-muted">
        {stats.added} line{stats.added === 1 ? "" : "s"} added, {stats.removed} removed
      </p>
      <div
        role="region"
        aria-label={label}
        // Focusable so the keyboard can scroll it.
        tabIndex={0}
        className="vp-scroll max-h-72 overflow-y-auto rounded-md border border-vp-border bg-vp-void py-1 font-mono text-xs leading-5"
      >
        {lines.map((line, index) => {
          const row = ROWS[line.kind];
          return (
            <div
              key={index}
              data-diff-line={line.kind}
              className={`flex border-l-2 pr-2 ${row.className}`}
            >
              <span
                aria-hidden="true"
                data-diff-marker
                className={`w-6 shrink-0 text-center font-semibold select-none ${
                  line.kind === "add"
                    ? "text-vp-verified"
                    : line.kind === "remove"
                      ? "text-vp-block"
                      : ""
                }`}
              >
                {row.marker}
              </span>
              <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">
                {row.spoken ? <span className="sr-only">{row.spoken}</span> : null}
                {revealHidden(line.text) || " "}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
