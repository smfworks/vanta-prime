import { SlashMenu, type Menu } from "./SlashMenu.js";
import { TemplatePicker } from "./TemplatePicker.js";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type { DraftImage, FailedSend, PromptInput } from "../../chatStore.js";
import { IconAlert, IconArrowRight, IconX } from "../icons.js";
import { Button } from "../primitives.js";

/** The gateway closes connections that send more than 2 MB, so stay well below. */
const MAX_IMAGE_CHARS = 1_800_000;
const MAX_HEIGHT_PX = 200;

export interface AgentOption {
  id: string;
  name: string;
}

function readImage(file: File): Promise<DraftImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        id: crypto.getRandomValues(new Uint32Array(2)).join("-"),
        name: file.name || "pasted image",
        dataUri: String(reader.result),
      });
    reader.onerror = () => reject(new Error("The image could not be read."));
    reader.readAsDataURL(file);
  });
}

function isDialogOpen(): boolean {
  return document.querySelector('dialog[open], [role="dialog"]') !== null;
}

/** Render with the session id as key, so nothing typed can cross sessions. */
export function Composer({
  scoped = false,
  draft,
  failedSend,
  online,
  running,
  sending,
  stopping,
  posture,
  agents,
  visionReady,
  regulatoryOn,
  onDraft,
  onSend,
  onStop,
  onDismissFailure,
}: {
  scoped?: boolean;
  draft: PromptInput;
  failedSend?: FailedSend;
  online: boolean;
  /** Any turn is running in this session, including one started elsewhere. */
  running: boolean;
  /** A turn sent from this console is running. */
  sending: boolean;
  stopping: boolean;
  posture: string;
  agents: AgentOption[];
  visionReady: boolean;
  regulatoryOn: boolean;
  onDraft: (patch: Partial<PromptInput>) => void;
  onSend: (input: PromptInput) => void;
  onStop: () => void;
  onDismissFailure: () => void;
}) {
  const box = useRef<HTMLTextAreaElement | null>(null);
  const latest = useRef(draft);
  latest.current = draft;
  const [imageError, setImageError] = useState("");
  const menu = useRef<Menu>(null);
  const [caret, move] = useState(0);
  const hintId = useId();
  const canStop = running && online && !stopping;
  const canSend = online && !sending && (draft.text.trim().length > 0 || draft.images.length > 0);

  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight + 2, MAX_HEIGHT_PX)}px`;
  }, [draft.text]);

  const stop = useRef(onStop);
  stop.current = onStop;
  useEffect(() => {
    if (!canStop) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (menu.current?.open || event.key !== "Escape" || event.isComposing || isDialogOpen())
        return;
      event.preventDefault();
      stop.current();
    };
    // Capture runs before a dialog reacts to the same key and disappears.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [canStop]);

  function submit(event?: FormEvent): void {
    event?.preventDefault();
    if (canSend) onSend({ ...draft, text: draft.text.trim() });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (menu.current?.key(event)) return;
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  async function onPaste(event: ClipboardEvent<HTMLTextAreaElement>): Promise<void> {
    if (scoped) return;
    const files = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
    if (files.length === 0) return;
    event.preventDefault();
    setImageError("");
    try {
      const added = await Promise.all(files.map(readImage));
      const images = [...latest.current.images, ...added];
      if (images.reduce((sum, image) => sum + image.dataUri.length, 0) > MAX_IMAGE_CHARS) {
        setImageError("Images can total about 1.3 MB per message. Paste a smaller one.");
        return;
      }
      onDraft({ images });
    } catch (err: unknown) {
      setImageError(err instanceof Error ? err.message : "The image could not be read.");
    }
  }

  return (
    <form onSubmit={submit} className="shrink-0 border-t border-vp-border p-3 sm:px-5">
      <div className="mx-auto max-w-[760px] space-y-2">
        {failedSend ? (
          <div
            role="alert"
            data-failed-send
            className="flex flex-wrap items-center gap-2 rounded-md border border-vp-block/40 bg-vp-block/10 px-3 py-2 text-sm"
          >
            <span className="min-w-0 flex-1 break-words">{failedSend.message}</span>
            <Button
              size="sm"
              variant="primary"
              disabled={!online || sending}
              onClick={() => onSend(failedSend)}
            >
              Retry
            </Button>
            <Button size="sm" onClick={onDismissFailure}>
              Dismiss
            </Button>
          </div>
        ) : null}
        {draft.images.length > 0 ? (
          <ul aria-label="Attached images" className="flex flex-wrap gap-2">
            {draft.images.map((image) => (
              <li key={image.id} className="relative">
                <img
                  src={image.dataUri}
                  alt={image.name}
                  className="h-16 w-16 rounded-md border border-vp-border object-cover"
                />
                <button
                  type="button"
                  aria-label={`Remove ${image.name}`}
                  onClick={() =>
                    onDraft({ images: draft.images.filter((item) => item.id !== image.id) })
                  }
                  className="absolute -top-1.5 -right-1.5 cursor-pointer rounded-full border border-vp-border bg-vp-fill p-1"
                >
                  <IconX aria-hidden="true" className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {draft.images.length > 0 && !visionReady ? (
          <p role="status" data-vision-notice className="flex gap-2 text-sm text-vp-warn">
            <IconAlert className="mt-1 h-4 w-4 shrink-0" />
            <span>
              No vision provider is configured, so the agent can't read this image. Remove it, or{" "}
              <a href="#/settings/providers" className="underline">
                set up a vision provider
              </a>
              .
            </span>
          </p>
        ) : null}
        {imageError ? (
          <p role="alert" className="text-sm text-vp-block">
            {imageError}
          </p>
        ) : null}
        {scoped && (
          <>
            <div className="text-sm">
              <TemplatePicker
                insert={(value) => {
                  onDraft({ text: draft.text + value });
                  box.current?.focus();
                }}
              />
            </div>
            <SlashMenu
              menu={menu}
              botId={draft.agentId}
              text={draft.text}
              caret={caret}
              change={(text) => onDraft({ text })}
            />
          </>
        )}
        <div className="flex items-end gap-2">
          <label className="sr-only" htmlFor="chat-message">
            Message
          </label>
          <textarea
            id="chat-message"
            ref={box}
            rows={1}
            value={draft.text}
            onSelect={(e) => move(e.currentTarget.selectionStart)}
            onChange={(event) => {
              move(event.target.selectionStart);
              onDraft({ text: event.target.value });
            }}
            onKeyDown={onKeyDown}
            onPaste={(event) => void onPaste(event)}
            aria-describedby={hintId}
            placeholder="Give Vanta Prime a task…"
            className="vp-control vp-scroll min-w-0 flex-1 resize-none rounded-md px-3 py-2 text-base"
          />
          {running ? (
            <Button variant="danger" className="h-[42px]" onClick={onStop} disabled={!canStop}>
              {stopping ? "Stopping" : "Stop"} <IconX aria-hidden="true" className="h-4 w-4" />
            </Button>
          ) : null}
          {sending ? null : (
            <Button type="submit" variant="primary" className="h-[42px]" disabled={!canSend}>
              Send <IconArrowRight aria-hidden="true" className="h-4 w-4" />
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-vp-muted">
          <a
            href="#/settings/capabilities"
            data-posture
            title="Review what the agent may do"
            className="underline decoration-vp-border underline-offset-4 hover:text-vp-text"
          >
            {posture}
          </a>
          {agents.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <label htmlFor="chat-agent">Agent</label>
              <select
                id="chat-agent"
                value={draft.agentId}
                onChange={(event) => onDraft({ agentId: event.target.value })}
                className="vp-control max-w-40 rounded px-1.5 py-0.5 text-xs"
              >
                <option value="">Automatic</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {regulatoryOn ? <span>Regulatory Mode: cited sources only</span> : null}
          <span id={hintId} className="hidden sm:ml-auto sm:inline">
            Enter to send, Shift+Enter for a new line
          </span>
        </div>
      </div>
    </form>
  );
}
