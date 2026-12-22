import { useEffect, useRef, type FormEvent } from "react";
import { mergeTimeline } from "../chatTimeline.js";
import type { StreamItem, TranscriptEntry } from "../types.js";
import { IconArrowRight, IconChat, IconX } from "./icons.js";
import { Badge, Button, EmptyState, SectionTitle, Timestamp, type Tone } from "./primitives.js";

const EVENT_META: Record<StreamItem["kind"], { label: string; tone: Tone }> = {
  info: { label: "System", tone: "neutral" },
  block: { label: "Blocked by policy", tone: "danger" },
  delivery: { label: "Scheduled delivery", tone: "active" },
  error: { label: "Error", tone: "danger" },
  verdict: { label: "Verification", tone: "neutral" },
};

function MessageRow({ entry }: { entry: TranscriptEntry }) {
  const speaker =
    entry.role === "user"
      ? "You"
      : entry.role === "assistant"
        ? "Vanta"
        : entry.toolName
          ? `Tool · ${entry.toolName}`
          : "Tool";
  return (
    <article
      data-message-role={entry.role}
      className={`rounded-[10px] border px-4 py-3 ${
        entry.role === "user" ? "border-vp-border bg-vp-elevated" : "border-transparent"
      }`}
    >
      <div className="flex items-center gap-2 text-xs text-vp-muted">
        <span className="font-semibold text-vp-text">{speaker}</span>
        <Timestamp value={entry.timestamp} />
      </div>
      <div
        className={`mt-1 whitespace-pre-wrap break-words ${
          entry.role === "tool" ? "font-mono text-xs leading-5 text-vp-muted" : ""
        }`}
      >
        {entry.content}
      </div>
    </article>
  );
}

function EventRow({ item }: { item: StreamItem }) {
  const meta = EVENT_META[item.kind];
  return (
    <div data-event-kind={item.kind} className="flex flex-wrap items-start gap-2 px-4 text-sm">
      <Badge tone={meta.tone}>{meta.label}</Badge>
      {item.chip ? (
        <Badge tone={item.chip === "PASS" || item.chip === "REPAIRED" ? "success" : "danger"}>
          <span>{item.chip}</span>
        </Badge>
      ) : null}
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-vp-muted">
        {item.text}
      </span>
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
  const scroller = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);
  const rows = mergeTimeline(transcript, stream);

  // Follow new content unless the operator has scrolled up to read.
  useEffect(() => {
    const node = scroller.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
  }, [rows.length, streamingText, streaming]);

  return (
    <section
      id="stream"
      className="vp-panel flex h-[calc(100dvh-15rem)] min-h-[26rem] min-w-0 flex-col overflow-hidden rounded-[10px] lg:h-[calc(100dvh-7rem)]"
    >
      <div className="flex items-center justify-between gap-3 border-b border-vp-border px-5 py-3">
        <SectionTitle
          icon={<IconChat />}
          kicker="Every tool call is checked by policy and written to the audit log"
          title="Conversation"
        />
        {turnRunning ? (
          <span className="flex shrink-0 items-center gap-2 text-xs text-vp-electric">
            <span aria-hidden="true" className="vp-run-indicator h-2 w-2 rounded-full" />
            Running
          </span>
        ) : null}
      </div>
      <div
        ref={scroller}
        onScroll={(event) => {
          const node = event.currentTarget;
          pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
        }}
        className="vp-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-4 sm:px-5"
      >
        {rows.map((row) =>
          row.type === "message" ? (
            <MessageRow key={row.key} entry={row.entry} />
          ) : (
            <EventRow key={row.key} item={row.item} />
          )
        )}
        {streaming && (
          <article aria-live="polite" aria-label="Streaming assistant response" className="px-4 py-3">
            <div className="text-xs font-semibold text-vp-text">Vanta</div>
            <div className="mt-1 whitespace-pre-wrap break-words">
              {streamingText || "Waiting for the model…"}
            </div>
          </article>
        )}
        {rows.length === 0 && !streaming && (
          <EmptyState
            title="Ready for your first task"
            action={
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                {[
                  "Summarize the workspace",
                  "Draft a nightly digest",
                  "List enabled capabilities",
                ].map((suggestion) => (
                  <Button key={suggestion} size="sm" onClick={() => onPrompt(suggestion)}>
                    {suggestion}
                  </Button>
                ))}
              </div>
            }
          >
            Turn on what the agent may do in{" "}
            <a href="#/settings/capabilities" className="text-vp-electric underline">
              Capabilities
            </a>
            , or start with one of these.
          </EmptyState>
        )}
      </div>
      <form onSubmit={onSubmit} className="border-t border-vp-border p-3 sm:p-4">
        <div className="flex gap-2">
          <input
            value={prompt}
            onChange={(event) => onPrompt(event.target.value)}
            aria-label="Message"
            placeholder="Give Vanta Prime a task…"
            className="vp-control min-w-0 flex-1 rounded-md px-3 py-2.5 text-base"
          />
          {turnRunning ? (
            <Button variant="danger" onClick={onStop} disabled={!online}>
              Stop <IconX className="h-4 w-4" />
            </Button>
          ) : (
            <Button type="submit" variant="primary" disabled={!online || !prompt.trim()}>
              Execute <IconArrowRight className="h-4 w-4" />
            </Button>
          )}
        </div>
        {regulatoryOn ? (
          <p className="mt-2 text-xs text-vp-muted">
            Regulatory mode is on: answers use validated sources with strict citations.
          </p>
        ) : null}
      </form>
    </section>
  );
}
