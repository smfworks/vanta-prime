import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { copyText } from "../../clipboard.js";

const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

/**
 * Only absolute web and mail links survive. Relative and fragment links would
 * let model output navigate the console itself.
 */
export function safeLink(url: string | undefined): string {
  const trimmed = (url ?? "").trim();
  return SAFE_LINK.test(trimmed) ? trimmed : "";
}

function SafeLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-vp-electric underline">
      {children}
    </a>
  );
}

/** The parts of a syntax tree node that text extraction needs. */
interface TextNode {
  value?: unknown;
  children?: unknown[];
}

function nodeText(node: unknown): string {
  const { value, children } = (node ?? {}) as TextNode;
  if (typeof value === "string") return value;
  return (children ?? []).map(nodeText).join("");
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(): Promise<void> {
    setStatus((await copyText(code)) ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), 2_000);
  }

  return (
    <div data-code-block className="overflow-hidden rounded-[10px] border border-vp-border bg-vp-void">
      <div className="flex items-center justify-between border-b border-vp-border px-3 py-1 text-xs text-vp-muted">
        <span className="font-mono">{language || "text"}</span>
        <button
          type="button"
          onClick={() => void copy()}
          className="cursor-pointer rounded px-2 py-1 font-medium hover:text-vp-text"
        >
          <span aria-live="polite">
            {status === "copied" ? "Copied" : status === "failed" ? "Couldn't copy" : "Copy"}
          </span>
        </button>
      </div>
      <pre className="vp-scroll overflow-x-auto p-3 font-mono text-xs leading-5">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const COMPONENTS: Components = {
  // The page and panel already use h1 and h2.
  h1: ({ children }) => <h3 className="text-lg font-semibold">{children}</h3>,
  h2: ({ children }) => <h4 className="text-base font-semibold">{children}</h4>,
  h3: ({ children }) => <h5 className="font-semibold">{children}</h5>,
  h4: ({ children }) => <h6 className="font-semibold">{children}</h6>,
  a: ({ href, children }) => {
    const safe = safeLink(href);
    return safe ? <SafeLink href={safe}>{children}</SafeLink> : <span>{children}</span>;
  },
  // Loading an image would send its URL, and any data packed into it, to a remote host.
  img: ({ src, alt }) => {
    const safe = safeLink(typeof src === "string" ? src : undefined);
    return (
      <span
        data-blocked-image
        className="inline-flex max-w-full flex-wrap items-baseline gap-x-2 rounded-md border border-dashed border-vp-border px-2 py-1 text-xs text-vp-muted"
      >
        <span>Image not loaded{alt ? `: ${alt}` : ""}</span>
        {safe ? <SafeLink href={safe}>Open link</SafeLink> : null}
      </span>
    );
  },
  pre: ({ node }) => {
    const code = node?.children[0];
    const classes = code?.type === "element" ? code.properties.className : undefined;
    const language = Array.isArray(classes)
      ? String(classes[0] ?? "").replace(/^language-/, "")
      : "";
    return <CodeBlock language={language} code={nodeText(node).replace(/\n$/, "")} />;
  },
  code: ({ children }) => (
    <code className="rounded bg-vp-elevated px-1 py-0.5 font-mono text-[0.85em] break-words">
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="vp-scroll overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
};

/** Renders untrusted model output. Raw HTML is shown as text because no HTML plugin is used. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="vp-markdown min-w-0 break-words">
      <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={safeLink} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
