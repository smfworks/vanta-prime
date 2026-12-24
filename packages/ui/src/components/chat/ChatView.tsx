import { LiveStatus } from "../ui/LiveStatus.js";
import { Markdown } from "./Markdown.js";
import { ProgressSummary } from "./ProgressSummary.js";
import { ArtifactCard } from "./ArtifactCard.js";
import { TurnActions } from "./TurnActions.js";
import { turnOrigin } from "../../chatStore.js";
import { quote, type ChatBlock } from "../../chatBlocks.js";
import { WorkspaceLayout } from "../WorkspaceLayout.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { runningTurn, type PromptInput, type SessionChat } from "../../chatStore.js";
import { SUGGESTIONS } from "../../chatFormat.js";
import type { ApprovalRecord, SettingsShape } from "../../types.js";
import { IconFolder, IconSliders } from "../icons.js";
import { Button, EmptyState, ProgressRing } from "../primitives.js";
import { Composer, type AgentOption } from "./Composer.js";
import { Inspector, type InspectorTab, type StepSelection } from "./Inspector.js";
import { MessageTurn } from "./MessageTurn.js";

const NEAR_BOTTOM_PX = 80;

function StarterSuggestions({
  settings,
  sourceCount,
  onPick,
}: {
  settings: SettingsShape | null;
  sourceCount: number;
  onPick: (text: string) => void;
}) {
  const needsSources = settings?.regulatory.enabled && sourceCount === 0;
  return (
    <EmptyState title="Ready for your first task">
      {needsSources ? (
        <p className="mb-3">
          Regulatory Mode is on, but there are no validated sources to cite.{" "}
          <a href="#/library/sources" className="text-vp-electric underline">
            Add a source
          </a>{" "}
          first.
        </p>
      ) : null}
      <ul className="space-y-2">
        {SUGGESTIONS.map(({ text, capability }) => {
          const off = capability && !settings?.capabilities[capability.key]?.enabled;
          return (
            <li key={text}>
              <Button size="sm" disabled={Boolean(off)} onClick={() => onPick(text)}>
                {text}
              </Button>
              {off ? (
                <p className="mt-1 text-xs">
                  Needs “{capability.label}”, which is off.{" "}
                  <a href="#/settings/capabilities" className="text-vp-electric underline">
                    Turn it on in Settings
                  </a>
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </EmptyState>
  );
}

export function ChatView({
  sessionId,
  title,
  chat,
  loading,
  online,
  settings,
  sourceCount,
  posture,
  agents,
  visionReady,
  approvals,
  responding,
  notice,
  renderSessions,
  onDraft,
  onSend,
  onStop,
  onDismissFailure,
  onRespond,
}: {
  sessionId: string;
  title: string;
  chat: SessionChat;
  /** The saved transcript has not arrived yet. */
  loading: boolean;
  online: boolean;
  settings: SettingsShape | null;
  sourceCount: number;
  posture: string;
  agents: AgentOption[];
  visionReady: boolean;
  approvals: readonly ApprovalRecord[];
  /** Ids of approvals whose answer is on its way. */
  responding: ReadonlySet<string>;
  /** Approvals from elsewhere and load errors, shown above the conversation. */
  notice: ReactNode;
  renderSessions: (close: () => void) => ReactNode;
  onDraft: (patch: Partial<PromptInput>) => void;
  onSend: (input: PromptInput) => void;
  onStop: () => void;
  onDismissFailure: () => void;
  onRespond: (approvalId: string, approved: boolean) => void;
}) {
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [tab, setTab] = useState<InspectorTab>("step");
  const [selection, setSelection] = useState<StepSelection | null>(null);
  const [away, setAway] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);
  const lastTop = useRef(0);
  const { turns } = chat;
  const running = runningTurn(chat);
  const waiting = running?.steps.some((step) => step.state === "waiting") === true;

  function follow(): void {
    following.current = true;
    setAway(false);
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }

  useLayoutEffect(() => {
    follow();
    setSelection(null);
  }, [sessionId]);

  // New output moves the view only when the reader is already at the end.
  useLayoutEffect(() => {
    if (following.current) follow();
  }, [turns]);

  // A banner or a smaller window shrinks the view, which must not push the
  // newest approval buttons out of sight.
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (following.current) follow();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!sessionsOpen && !inspectorOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]")
      )
        return;
      if (sessionsOpen) setSessionsOpen(false);
      else setInspectorOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sessionsOpen, inspectorOpen]);

  // Stable callbacks keep finished turns from rendering again on every token.
  const respond = useRef(onRespond);
  respond.current = onRespond;
  const handleRespond = useCallback(
    (id: string, approved: boolean) => respond.current(id, approved),
    []
  );
  const openTab = useCallback((next: InspectorTab) => {
    setTab(next);
    setInspectorOpen(true);
  }, []);
  const inspect = useCallback(
    (turnId: string, stepId: string) => {
      setSelection({ turnId, stepId });
      openTab("step");
    },
    [openTab]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="max-h-[25%] overflow-auto empty:hidden">{notice}</div>
      <WorkspaceLayout
        close={() => setInspectorOpen(false)}
        inspector={
          inspectorOpen ? (
            <Inspector
              turns={turns}
              tab={tab}
              selection={selection}
              onTab={setTab}
              onClose={() => setInspectorOpen(false)}
            />
          ) : null
        }
      >
        {/* One instance: a sidebar on wide screens, a drawer on narrow ones. */}
        <div
          role={sessionsOpen ? "dialog" : undefined}
          aria-label={sessionsOpen ? "Sessions drawer" : undefined}
          className={
            sessionsOpen
              ? "fixed inset-0 z-50 flex lg:static lg:z-auto lg:block lg:min-h-0"
              : "hidden min-h-0 lg:block"
          }
        >
          {sessionsOpen ? (
            <button
              type="button"
              aria-label="Close sessions"
              onClick={() => setSessionsOpen(false)}
              className="absolute inset-0 bg-vp-scrim/60 lg:hidden"
            />
          ) : null}
          <div className="vp-scroll relative h-full w-[min(20rem,88vw)] overflow-y-auto bg-vp-surface lg:w-auto lg:bg-transparent">
            {renderSessions(() => setSessionsOpen(false))}
          </div>
        </div>

        <section
          id="stream"
          aria-label="Conversation"
          className="vp-panel relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--vp-card-radius)]"
        >
          <div className="flex flex-wrap shrink-0 items-center gap-2 border-b border-vp-border px-3 py-2 sm:px-5">
            <span className="lg:hidden">
              <Button size="sm" onClick={() => setSessionsOpen(true)}>
                <IconFolder /> Sessions
              </Button>
            </span>
            <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
            <LiveStatus
              key={sessionId}
              state={waiting ? "waiting" : running?.status ?? chat.turns.at(-1)?.status}
            />
            {running ? (
              <span className="flex shrink-0 items-center gap-2 text-xs text-vp-electric">
                <span aria-hidden="true" className="vp-run-indicator h-2 w-2 rounded-full" />
                <span className="sr-only sm:not-sr-only">Running</span>
              </span>
            ) : null}
            <Button
              size="sm"
              aria-expanded={inspectorOpen}
              onClick={() => setInspectorOpen((open) => !open)}
            >
              <IconSliders /> Inspector
            </Button>
          </div>
          <div className="relative min-h-0 flex-1">
            <div
              ref={scroller}
              data-chat-scroller
              onScroll={(event) => {
                const node = event.currentTarget;
                const near =
                  node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM_PX;
                // Growing content also changes the distance, so only a move up stops following.
                if (near) following.current = true;
                else if (node.scrollTop < lastTop.current) following.current = false;
                lastTop.current = node.scrollTop;
                setAway(!near && !following.current);
              }}
              className="vp-scroll h-full overflow-y-auto px-3 py-4 sm:px-5"
            >
              <div className="mx-auto max-w-[760px] space-y-8">
                {turns.map((turn) => (
                  <MessageTurn
                    reply={(value) => {
                      onDraft({
                        text: (chat.draft.text ? chat.draft.text + "\n" : "") + quote(value),
                      });
                      document.getElementById("chat-message")?.focus();
                    }}
                    key={turn.id}
                    turn={turn}
                    selectedStepId={
                      inspectorOpen && selection?.turnId === turn.id ? selection.stepId : undefined
                    }
                    approvals={approvals}
                    responding={responding}
                    onInspect={inspect}
                    onOpenTab={openTab}
                    onRespond={handleRespond}
                  />
                ))}
                {turns.length === 0 ? (
                  loading ? (
                    <p className="flex items-center gap-2 text-sm text-vp-muted">
                      <ProgressRing label="Loading" />
                      Loading conversation…
                    </p>
                  ) : (
                    <StarterSuggestions
                      settings={settings}
                      sourceCount={sourceCount}
                      onPick={(text) => onDraft({ text })}
                    />
                  )
                ) : null}
              </div>
            </div>
            {away ? (
              <Button
                size="sm"
                onClick={follow}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-vp-fill"
              >
                {waiting ? "Approval needed. Jump to it" : "Jump to latest"}
              </Button>
            ) : null}
          </div>
          <Composer
            key={sessionId}
            draft={chat.draft}
            failedSend={chat.failedSend}
            online={online}
            running={running !== undefined}
            sending={running?.local === true}
            stopping={running?.stopping === true}
            posture={posture}
            agents={agents}
            visionReady={visionReady}
            regulatoryOn={settings?.regulatory.enabled === true}
            onDraft={onDraft}
            onSend={(input) => {
              follow();
              onSend(input);
            }}
            onStop={onStop}
            onDismissFailure={onDismissFailure}
          />
        </section>
      </WorkspaceLayout>
    </div>
  );
}

export function ScopedTranscript({
  reply,
  branch,
  steps,
  jump,
  attach,
  turns,
  name,
  stream,
}: {
  turns: ChatBlock[];
  attach: (id: string) => void;
  reply: (value: string) => void;
  branch?: (index: number, retry: boolean) => void;
  steps: string[];
  jump?: number;
  name: string;
  stream: string;
}) {
  const end = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  let previousUser = -1;
  const parents = turns.map((turn, index) => {
    if (turn.role === "user") previousUser = index;
    return previousUser;
  });
  useLayoutEffect(() => {
    if (jump !== undefined) {
      document.getElementById("turn-" + jump)?.scrollIntoView({ block: "center" });
      return;
    }
    if (followBottom.current) end.current?.scrollIntoView({ block: "nearest" });
  }, [turns.length, stream, jump]);
  return (
    <div
      role="log"
      aria-live="off"
      tabIndex={0}
      aria-label="Conversation"
      onScroll={(event) => {
        const el = event.currentTarget;
        followBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="vp-scroll min-h-24 flex-1 space-y-4 overflow-auto py-4 [overflow-wrap:anywhere]"
    >
      {turns.map((turn, i) => (
        <div
          id={"turn-" + i}
          key={i}
          className={turn.role === "user" ? "rounded-lg bg-vp-surface p-4" : "p-3"}
        >
          <strong className="mb-2 block text-sm">
            {turn.role === "assistant" ? name : turn.role === "user" ? "You" : "Tool"}
          </strong>
          {turnOrigin(turn) && (
            <span className="rounded bg-vp-fill px-2 text-sm">{turnOrigin(turn)}</span>
          )}
          {turn.timestamp && (
            <time className="text-xs"> {new Date(turn.timestamp).toLocaleString()}</time>
          )}
          <ProgressSummary steps={turn.trace} />
          {turn.role === "assistant" ? (
            <Markdown text={turn.content} />
          ) : turn.role === "tool" ? (
            <ProgressSummary steps={[turn.content]} />
          ) : (
            <p className="whitespace-pre-wrap">{turn.content}</p>
          )}
          {turn.role === "assistant" && turn.runId && turn.artifactId && (
            <ArtifactCard
              artifactId={turn.artifactId}
              attach={attach}
              runId={turn.runId}
              content={turn.content}
            />
          )}
          <TurnActions
            text={turn.content}
            reply={reply}
            edit={branch && turn.role === "user" ? () => branch(i, false) : undefined}
            retry={
              branch && turn.role === "assistant" && parents[i] >= 0
                ? () => branch(parents[i], true)
                : undefined
            }
          />
        </div>
      ))}
      <ProgressSummary steps={steps} />
      {stream && <p className="whitespace-pre-wrap">{stream}</p>}
      <div ref={end} />
    </div>
  );
}
