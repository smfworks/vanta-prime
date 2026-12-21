import type { FormEvent } from "react";
import type { StreamItem, TranscriptEntry } from "../types.js";
import {
  IconAlert,
  IconArrowRight,
  IconBolt,
  IconLock,
  IconSend,
  IconShield,
  IconSparkles,
  IconTerminal,
  IconX,
} from "./icons.js";
import { SectionTitle } from "./primitives.js";

const STREAM_META: Record<
  StreamItem["kind"],
  {
    label: string;
    tone: string;
    border: string;
    card: string;
    iconBg: string;
    text: string;
  }
> = {
  info: {
    label: "SYSTEM",
    tone: "text-vp-muted",
    border: "border-vp-border/80",
    card: "bg-vp-void/45",
    iconBg: "bg-vp-surface/50",
    text: "text-vp-muted",
  },
  reply: {
    label: "VANTA",
    tone: "text-vp-electric",
    border: "border-vp-electric/25",
    card: "bg-vp-electric/[0.045]",
    iconBg: "bg-vp-electric/10",
    text: "text-vp-text",
  },
  block: {
    label: "POLICY",
    tone: "text-vp-block",
    border: "border-vp-block/35",
    card: "bg-vp-block/[0.06]",
    iconBg: "bg-vp-block/10",
    text: "text-vp-text/90",
  },
  delivery: {
    label: "DELIVERY",
    tone: "text-vp-verified",
    border: "border-vp-verified/30",
    card: "bg-vp-verified/[0.05]",
    iconBg: "bg-vp-verified/10",
    text: "text-vp-text/90",
  },
  error: {
    label: "ERROR",
    tone: "text-vp-block",
    border: "border-vp-block/45",
    card: "bg-vp-block/[0.08]",
    iconBg: "bg-vp-block/15",
    text: "text-vp-text/90",
  },
  verdict: {
    label: "VERIFY",
    tone: "text-vp-electric",
    border: "border-vp-electric/30",
    card: "bg-vp-electric/[0.05]",
    iconBg: "bg-vp-electric/10",
    text: "text-vp-text/90",
  },
};

function StreamIcon({ kind }: { kind: StreamItem["kind"] }) {
  switch (kind) {
    case "reply":
      return <IconSparkles className="h-3.5 w-3.5" />;
    case "block":
      return <IconLock className="h-3.5 w-3.5" />;
    case "delivery":
      return <IconSend className="h-3.5 w-3.5" />;
    case "error":
      return <IconAlert className="h-3.5 w-3.5" />;
    case "verdict":
      return <IconShield className="h-3.5 w-3.5" />;
    case "info":
      return <IconBolt className="h-3.5 w-3.5" />;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function StreamRow({ item }: { item: StreamItem }) {
  const meta = STREAM_META[item.kind];
  return (
    <div
      className={`flex gap-3 rounded-xl border px-3.5 py-3 ${meta.border} ${meta.card}`}
    >
      <span
        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${meta.border} ${meta.iconBg} ${meta.tone}`}
      >
        <StreamIcon kind={item.kind} />
      </span>
      <div className="min-w-0 flex-1">
        <div
          className={`flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.18em] ${meta.tone}`}
        >
          {meta.label}
          {item.chip && (
            <span
              className={`rounded border px-1.5 py-0.5 text-[9px] tracking-wider ${
                item.chip === "PASS" || item.chip === "REPAIRED"
                  ? "border-vp-verified/40 text-vp-verified"
                  : "border-vp-block/40 text-vp-block"
              }`}
            >
              {item.chip}
            </span>
          )}
          <span className="h-px w-5 bg-current opacity-30" />
        </div>
        <div
          className={`mt-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-5 ${meta.text}`}
        >
          {item.text}
        </div>
      </div>
    </div>
  );
}

export function StreamPanel({
  transcript,
  stream,
  streaming,
  streamingText,
  prompt,
  online,
  turnRunning,
  regulatoryOn,
  onPrompt,
  onSubmit,
  onStop,
}: {
  transcript: TranscriptEntry[];
  stream: StreamItem[];
  streaming: boolean;
  streamingText: string;
  prompt: string;
  online: boolean;
  turnRunning: boolean;
  regulatoryOn: boolean;
  onPrompt: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  onStop: () => void;
}) {
  return (
    <section
      id="stream"
      className="vp-panel vp-panel-top-line flex flex-1 flex-col overflow-hidden rounded-2xl"
    >
      <div className="flex items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconTerminal />}
          kicker="Live session"
          title="Operator Stream"
        />
        <div className="flex items-center gap-2 rounded-full border border-vp-border/80 bg-vp-void/50 px-2.5 py-1 font-mono text-[9px] uppercase tracking-[0.16em] text-vp-muted">
          <span className="vp-pulse h-1.5 w-1.5 rounded-full bg-vp-electric shadow-[0_0_8px_#00D2FF]" />
          {streaming ? "streaming" : "live"}
        </div>
      </div>
      <div className="vp-scroll flex min-h-[320px] flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-4 sm:px-5">
        {transcript.map((entry, index) => (
          <StreamRow
            key={`${entry.timestamp}-${entry.role}-${index}`}
            item={{
              id: index,
              kind: entry.role === "assistant" ? "reply" : "info",
              text:
                entry.role === "user"
                  ? `You: ${entry.content}`
                  : entry.content,
            }}
          />
        ))}
        {streaming && (
          <div
            aria-live="polite"
            aria-label="Streaming assistant response"
            className="flex gap-3 rounded-xl border border-vp-electric/30 bg-vp-electric/[0.06] px-3.5 py-3"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.18em] text-vp-electric">
                <span className="vp-pulse h-1.5 w-1.5 rounded-full bg-vp-electric" />
                Streaming
              </div>
              <div className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-vp-text">
                {streamingText || "Waiting for model tokens…"}
              </div>
            </div>
          </div>
        )}
        {stream.map((item) => (
          <StreamRow key={item.id} item={item} />
        ))}
        {stream.length === 1 && transcript.length === 0 && !streaming && (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-vp-border/70 bg-vp-void/20 px-6 py-10 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-vp-electric/25 bg-vp-electric/[0.06] text-vp-electric shadow-[0_0_30px_rgba(0,210,255,0.12)]">
              <IconTerminal className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-vp-text">
                Ready for your first task
              </div>
              <div className="mt-1.5 max-w-sm text-xs leading-5 text-vp-muted">
                Enable a capability in Security Posture, or try one of these prompts. Every call stays policy-gated and audited.
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {[
                "Summarize the workspace",
                "Draft a nightly digest",
                "List enabled capabilities",
              ].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => onPrompt(suggestion)}
                  className="vp-button-ghost cursor-pointer rounded-full px-3 py-1.5 text-[11px]"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <form
        onSubmit={onSubmit}
        className="border-t border-vp-border/70 bg-vp-void/30 p-4"
      >
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <div className="relative min-w-0 flex-1">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-vp-muted/60">
              <IconTerminal className="h-4 w-4" />
            </span>
            <input
              value={prompt}
              onChange={(e) => onPrompt(e.target.value)}
              placeholder="Give Vanta Prime a task…"
              className="vp-control w-full rounded-xl py-3 pl-10 pr-3 text-sm"
              disabled={!online}
            />
          </div>
          {turnRunning ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl border border-vp-block/50 bg-vp-block/15 px-5 py-3 text-sm font-semibold text-vp-block transition hover:bg-vp-block/25"
            >
              Stop <IconX className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!online || !prompt.trim()}
              className="vp-button-primary inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:cursor-not-allowed"
            >
              Execute <IconArrowRight className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="mt-2 flex items-center justify-between gap-3 px-1 font-mono text-[9px] uppercase tracking-[0.14em] text-vp-muted/70">
          <span>Policy-gated · audit-logged</span>
          <span className={regulatoryOn ? "text-vp-verified" : ""}>
            {regulatoryOn ? "Strict citations" : "Standard mode"}
          </span>
        </div>
      </form>
    </section>
  );
}
