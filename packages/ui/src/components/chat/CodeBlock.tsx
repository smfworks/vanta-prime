import { lazy, Suspense, useState, useRef, useEffect } from "react";
import { DiffView } from "../ui/DiffView.js";
import { copyText } from "../../clipboard.js";
const Highlighted = lazy(() => import("./Highlighted.js"));
export function CodeBlock({ language, code }: { language: string; code: string }) {
  const diff =
    (/^(diff|patch)$/i.test(language) || /^diff --git /m.test(code)) && code.length < 32000;
  const [expanded, toggle] = useState(code.length < 8000);
  const [wrap, setWrap] = useState(false);
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(): Promise<void> {
    setStatus((await copyText(code)) ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), 2_000);
  }

  return (
    <div
      data-code-block
      className="overflow-hidden rounded-[10px] border border-vp-border bg-vp-void"
    >
      <div className="flex items-center justify-between border-b border-vp-border px-3 py-1 text-xs text-vp-muted">
        <button type="button" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          {expanded ? "Collapse" : "Expand"}{" "}
          <span className="rounded bg-vp-fill px-2 font-mono">
            {language || (diff ? "diff" : "text")}
          </span>
        </button>
        {!diff && (
          <button
            type="button"
            aria-pressed={wrap}
            onClick={(e) => {
              e.preventDefault();
              setWrap(!wrap);
            }}
          >
            Wrap
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            void copy();
          }}
          className="cursor-pointer rounded px-2 py-1 font-medium hover:text-vp-text"
        >
          <span aria-live="polite">
            {status === "copied" ? "Copied" : status === "failed" ? "Couldn't copy" : "Copy"}
          </span>
        </button>
      </div>
      {expanded &&
        (diff ? (
          <DiffView label="Patch changes" diff={code} />
        ) : (
          <pre
            tabIndex={0}
            style={{ whiteSpace: wrap ? "pre-wrap" : "pre" }}
            className="vp-scroll overflow-x-auto p-3 font-mono text-xs leading-5"
          >
            <code>
              <Suspense fallback={code}>
                <Highlighted language={language} code={code} />
              </Suspense>
            </code>
          </pre>
        ))}
    </div>
  );
}
