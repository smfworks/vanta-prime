import type {
  ApprovalRecord,
  BlockedToolShape,
  CitationShape,
  PromptResult,
  TranscriptEntry,
  TurnUsageShape,
  VerdictChip,
  VerificationShape,
} from "./types.js";

/**
 * Chat state for every session the console has touched, keyed by session id.
 * The reducer is pure: callers supply ids and times, and an action for one
 * session never changes another.
 */

export type ToolStepState =
  "running" | "waiting" | "completed" | "failed" | "blocked" | "cancelled";

export type TurnStatus = "running" | "completed" | "failed" | "cancelled" | "unanswered";

export interface ToolStep {
  /** Unique within its turn, even when a provider repeats call ids. */
  id: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  state: ToolStepState;
  startedAt: number;
  /** When execution began, after policy and approval. */
  executedAt?: number;
  endedAt?: number;
  output?: string;
  error?: string;
  approvalId?: string;
  approvalSummary?: string;
  /** Capability named by the approval request. */
  capability?: string;
  approved?: boolean;
  /** Policy code and plain reason for a step that did not complete. */
  code?: string;
  reason?: string;
  /** True when the final state came from the end of the turn, not a result event. */
  inferred?: boolean;
  /** Built from an approval request because the start event was not seen. */
  provisional?: boolean;
}

export interface FileChange {
  snapshotId: string;
  path: string;
  toolName: string;
}

export interface ChatTurn {
  id: string;
  /** Sent from this console, so its RPC response will settle it. */
  local: boolean;
  user?: { text: string; imageCount: number; timestamp: string };
  steps: ToolStep[];
  answer: string;
  answeredAt?: string;
  status: TurnStatus;
  stopping?: boolean;
  startedAt: number;
  endedAt?: number;
  /** Policy blocks that could not be matched to a step. */
  notices: BlockedToolShape[];
  verifications: VerificationShape[];
  files: FileChange[];
  citations: CitationShape[];
  regulatoryPassed?: boolean;
  durationMs?: number;
  usage?: TurnUsageShape;
  error?: string;
  /** The connection dropped mid-turn, so the gateway may still be working. */
  connectionLost?: boolean;
  /** Position in the saved transcript, once known. */
  savedIndex?: number;
  /** Saved turns that existed when this one began. Null when not loaded yet. */
  baseline: number | null;
}

export interface DraftImage {
  id: string;
  name: string;
  dataUri: string;
}

export interface PromptInput {
  text: string;
  images: DraftImage[];
  agentId: string;
}

export interface FailedSend extends PromptInput {
  turnId: string;
  message: string;
}

export interface SessionChat {
  turns: ChatTurn[];
  draft: PromptInput;
  /** What the running local turn sent, kept so a failure can restore it. */
  sending?: PromptInput & { turnId: string };
  failedSend?: FailedSend;
  /** Number of turns in the saved transcript, or null before the first load. */
  savedCount: number | null;
}

export interface ChatState {
  sessions: Record<string, SessionChat>;
}

export type ChatAction =
  | { type: "reset" }
  | { type: "transcript/loaded"; sessionId: string; entries: readonly TranscriptEntry[] }
  | { type: "draft/changed"; sessionId: string; patch: Partial<PromptInput> }
  | { type: "failure/dismissed"; sessionId: string }
  | { type: "turn/started"; sessionId: string; turnId: string; input: PromptInput; at: number }
  | { type: "turn/settled"; sessionId: string; turnId: string; result: PromptResult; at: number }
  | {
      type: "turn/failed";
      sessionId: string;
      turnId: string;
      message: string;
      connectionLost: boolean;
      at: number;
    }
  | { type: "turn/stopping"; sessionId: string; stopping: boolean }
  | { type: "turn/cancelled"; sessionId: string; at: number }
  | { type: "delta"; sessionId: string; delta: string; at: number }
  | {
      type: "tool";
      sessionId: string;
      phase: string;
      callId: string;
      toolName: string;
      args?: Record<string, unknown>;
      result?: string;
      error?: string;
      at: number;
    }
  | { type: "verdict"; sessionId: string; verdict: VerificationShape }
  | { type: "approval/requested"; approval: ApprovalRecord; at: number }
  | { type: "approval/resolved"; approvalId: string; status: string; at: number }
  | { type: "file/changed"; sessionId: string; change: FileChange };

export const EMPTY_DRAFT: PromptInput = { text: "", images: [], agentId: "" };
export const EMPTY_SESSION: SessionChat = { turns: [], draft: EMPTY_DRAFT, savedCount: null };
export const EMPTY_CHAT: ChatState = { sessions: {} };

/** The gateway saves this text as the answer of a cancelled turn. */
const CANCELLED_OUTPUT = "Turn cancelled.";
/** Output still arriving this soon after a stop belongs to the stopped turn. */
const LATE_EVENT_MS = 2_000;
const MAX_OUTPUT_CHARS = 20_000;
export const NO_RESULT_REASON =
  "The turn ended without a result for this tool. It may not exist or may be unavailable.";

export function sessionChat(state: ChatState, sessionId: string): SessionChat {
  return state.sessions[sessionId] ?? EMPTY_SESSION;
}

export function runningTurn(chat: SessionChat): ChatTurn | undefined {
  return chat.turns.findLast((turn) => turn.status === "running");
}

const isOpen = (step: ToolStep): boolean => step.state === "running" || step.state === "waiting";

function clip(text: string | undefined): string | undefined {
  if (text === undefined || text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n… output shortened for display`;
}

function newTurn(fields: Partial<ChatTurn> & Pick<ChatTurn, "id" | "startedAt">): ChatTurn {
  return {
    local: false,
    steps: [],
    answer: "",
    status: "running",
    notices: [],
    verifications: [],
    files: [],
    citations: [],
    baseline: null,
    ...fields,
  };
}

function updateSession(
  state: ChatState,
  sessionId: string,
  update: (chat: SessionChat) => SessionChat
): ChatState {
  if (!sessionId) return state;
  const before = sessionChat(state, sessionId);
  const after = update(before);
  if (after === before) return state;
  return { sessions: { ...state.sessions, [sessionId]: after } };
}

function replaceTurn(chat: SessionChat, turn: ChatTurn): SessionChat {
  return { ...chat, turns: chat.turns.map((item) => (item.id === turn.id ? turn : item)) };
}

function replaceStep(turn: ChatTurn, step: ToolStep): ChatTurn {
  return { ...turn, steps: turn.steps.map((item) => (item.id === step.id ? step : item)) };
}

/** The message reached the gateway after all, so stop offering to send it again. */
function confirmDelivered(chat: SessionChat, turnId: string): SessionChat {
  const failed = chat.failedSend;
  if (failed?.turnId !== turnId) return chat;
  const untouched = chat.draft.text === failed.text && chat.draft.images === failed.images;
  return {
    ...chat,
    failedSend: undefined,
    draft: untouched ? { ...chat.draft, text: "", images: [] } : chat.draft,
  };
}

/** Puts an undelivered or failed message back in the box and offers to repeat it. */
function restoreSend(chat: SessionChat, turnId: string, message: string): SessionChat {
  const sent = chat.sending;
  if (sent?.turnId !== turnId) return chat;
  const empty = !chat.draft.text.trim() && chat.draft.images.length === 0;
  return {
    ...chat,
    sending: undefined,
    failedSend: { ...sent, message },
    // Never overwrite something typed while the turn was running.
    draft: empty ? { ...chat.draft, text: sent.text, images: sent.images } : chat.draft,
  };
}

/**
 * Finds the turn that live events belong to. Turns started elsewhere, such as
 * by another console or before a page reload, are picked up here. Returns null
 * for output that trails a turn the operator already stopped.
 */
function openTurn(chat: SessionChat, at: number): { chat: SessionChat; turn: ChatTurn } | null {
  const running = runningTurn(chat);
  if (running) return { chat, turn: running };
  const last = chat.turns.at(-1);
  if (last?.status === "cancelled" && last.endedAt && at - last.endedAt < LATE_EVENT_MS) {
    return null;
  }
  if (last && (last.status === "unanswered" || last.connectionLost)) {
    const turn: ChatTurn = {
      ...last,
      local: false,
      status: "running",
      error: undefined,
      connectionLost: undefined,
      endedAt: undefined,
    };
    return { chat: confirmDelivered(replaceTurn(chat, turn), turn.id), turn };
  }
  const turn = newTurn({
    id: `observed-${at}-${chat.turns.length}`,
    startedAt: at,
    baseline: chat.savedCount,
  });
  return { chat: { ...chat, turns: [...chat.turns, turn] }, turn };
}

/* Saved transcript ------------------------------------------------------ */

/** The gateway saves one metadata line per image after the message text. */
export function splitImageSummaries(content: string): { text: string; imageCount: number } {
  const lines = content.split("\n");
  let imageCount = 0;
  while (/^\[image mimeType=.*\]$/.test(lines.at(-1) ?? "")) {
    lines.pop();
    imageCount++;
  }
  return { text: lines.join("\n"), imageCount };
}

function savedTurns(entries: readonly TranscriptEntry[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  entries.forEach((entry) => {
    const at = Date.parse(entry.timestamp) || 0;
    let turn = turns.at(-1);
    if (entry.role === "user" || !turn || (entry.role === "assistant" && turn.answeredAt)) {
      turn = newTurn({
        id: `saved-${turns.length}`,
        startedAt: at,
        status: "unanswered",
        savedIndex: turns.length,
        baseline: turns.length,
      });
      turns.push(turn);
    }
    if (entry.role === "user") {
      turn.user = { ...splitImageSummaries(entry.content), timestamp: entry.timestamp };
    } else if (entry.role === "assistant") {
      const cancelled = entry.content === CANCELLED_OUTPUT;
      // The footer already says that a turn was cancelled.
      turn.answer = cancelled ? "" : entry.content;
      turn.answeredAt = entry.timestamp;
      turn.status = cancelled ? "cancelled" : "completed";
    } else {
      turn.steps.push({
        id: `saved-step-${turn.steps.length}`,
        callId: "",
        toolName: entry.toolName ?? "tool",
        args: {},
        state: "completed",
        startedAt: at,
        output: clip(entry.content),
      });
    }
  });
  return turns;
}

/** Saved text can lose secrets to the gateway's scrubber. */
function sameMessage(live: ChatTurn, saved: ChatTurn): boolean {
  if (!live.user) return true;
  if (!saved.user) return false;
  const liveText = live.user.text.trim();
  const savedText = saved.user.text.trim();
  return savedText === liveText || savedText.includes("[REDACTED");
}

function findSaved(live: ChatTurn, saved: ChatTurn[], from: number): number {
  if (live.savedIndex !== undefined) {
    const known = saved[live.savedIndex];
    return known && live.savedIndex >= from && sameMessage(live, known) ? live.savedIndex : -1;
  }
  if (live.baseline === null) {
    // Nothing was loaded when this turn began, so only the newest can be it.
    const last = saved.length - 1;
    if (last < from || !sameMessage(live, saved[last]!)) return -1;
    return live.status === "running" && saved[last]!.status !== "unanswered" ? -1 : last;
  }
  const start = Math.max(from, live.baseline);
  return saved.findIndex((turn, index) => index >= start && sameMessage(live, turn));
}

function mergeSaved(live: ChatTurn, saved: ChatTurn, savedIndex: number, at: number): ChatTurn {
  const redacted = saved.user?.text.includes("[REDACTED") ?? false;
  const merged: ChatTurn = {
    ...live,
    savedIndex,
    user:
      live.user && !redacted
        ? { ...live.user, timestamp: saved.user?.timestamp ?? live.user.timestamp }
        : saved.user,
    steps: live.steps.length > 0 ? live.steps : saved.steps,
    answeredAt: saved.answeredAt ?? live.answeredAt,
  };
  if (saved.status === "unanswered") return merged;
  // A failure is saved as if it were an answer, but the footer already explains it.
  const failed = live.status === "failed" && !live.connectionLost;
  // A stopped turn keeps the partial answer the operator already saw.
  if (!failed && (saved.status !== "cancelled" || !live.answer)) {
    merged.answer = saved.answer;
  }
  // The RPC response settles local turns. Everything else settles here.
  if (
    (live.status === "running" && !live.local) ||
    live.status === "unanswered" ||
    live.connectionLost
  ) {
    merged.status = saved.status;
    merged.steps = settleSteps(merged.steps, {}, saved.status === "cancelled", at).steps;
    merged.endedAt = at;
    merged.error = undefined;
    merged.connectionLost = undefined;
  }
  return merged;
}

function applyTranscript(chat: SessionChat, entries: readonly TranscriptEntry[]): SessionChat {
  const saved = savedTurns(entries);
  const turns: ChatTurn[] = [];
  let next = 0;
  let delivered = chat;
  for (const live of chat.turns) {
    const plain = live.id.startsWith("saved-") && live.status !== "running";
    const index = findSaved(live, saved, next);
    if (index < 0) {
      // Turns known only from an earlier load are replaced by this one.
      if (plain) continue;
      const position = Math.min(saved.length, Math.max(next, live.baseline ?? saved.length));
      while (next < position) turns.push(saved[next++]!);
      turns.push(live.baseline === null ? { ...live, baseline: position } : live);
      continue;
    }
    while (next < index) turns.push(saved[next++]!);
    const match = saved[index]!;
    const at = Date.parse(match.answeredAt ?? "") || live.startedAt;
    turns.push(mergeSaved(live, match, index, at));
    // Only a dropped connection leaves doubt about whether the gateway answered.
    if (live.connectionLost && match.status !== "unanswered") {
      delivered = confirmDelivered(delivered, live.id);
    }
    next = index + 1;
  }
  while (next < saved.length) turns.push(saved[next++]!);
  return { ...delivered, turns, savedCount: saved.length };
}

/* Tool steps ------------------------------------------------------------ */

/**
 * Gives every open step a final state. The runtime sends no result event for
 * blocked or unknown calls, so those come from the turn result instead.
 */
function settleSteps(
  steps: readonly ToolStep[],
  result: Pick<PromptResult, "blockedTools" | "toolErrors">,
  cancelled: boolean,
  at: number
): { steps: ToolStep[]; unmatched: BlockedToolShape[] } {
  const out = [...steps];
  const claimed = new Set<number>();
  const claim = (toolName: string, state: ToolStepState): number => {
    const free = (index: number): boolean =>
      !claimed.has(index) && out[index]!.toolName === toolName;
    // Prefer a step whose live events already reported this same outcome.
    let index = out.findIndex((step, i) => free(i) && step.state === state);
    if (index < 0) index = out.findIndex((step, i) => free(i) && isOpen(step));
    if (index >= 0) claimed.add(index);
    return index;
  };
  const settle = (index: number, fields: Partial<ToolStep>): void => {
    const step = out[index]!;
    out[index] = { ...step, endedAt: step.endedAt ?? at, inferred: isOpen(step), ...fields };
  };
  const unmatched: BlockedToolShape[] = [];
  for (const blocked of result.blockedTools ?? []) {
    const index = claim(blocked.toolName, "blocked");
    if (index < 0) {
      unmatched.push(blocked);
      continue;
    }
    settle(index, {
      state: "blocked",
      code: blocked.code,
      reason: out[index]!.reason ?? blocked.reason,
    });
  }
  for (const failure of result.toolErrors ?? []) {
    const index = claim(failure.toolName, "failed");
    if (index >= 0) settle(index, { state: "failed", error: failure.message });
  }
  out.forEach((step, index) => {
    if (!isOpen(step)) return;
    settle(
      index,
      cancelled ? { state: "cancelled" } : { state: "failed", reason: NO_RESULT_REASON }
    );
  });
  return { steps: out, unmatched };
}

function findStep(turn: ChatTurn, callId: string, toolName: string): ToolStep | undefined {
  return (
    turn.steps.findLast((step) => step.callId === callId && isOpen(step)) ??
    turn.steps.find((step) => step.provisional && step.toolName === toolName && isOpen(step)) ??
    turn.steps.findLast((step) => step.callId === callId)
  );
}

function finishStep(
  step: ToolStep,
  action: { result?: string; error?: string; at: number }
): ToolStep {
  return {
    ...step,
    state: action.error === undefined ? "completed" : "failed",
    output: clip(action.result),
    error: clip(action.error),
    endedAt: action.at,
    reason: undefined,
    code: undefined,
    inferred: undefined,
  };
}

function applyTool(chat: SessionChat, action: Extract<ChatAction, { type: "tool" }>): SessionChat {
  if (action.phase === "result" && !runningTurn(chat)) {
    // A late result corrects a guessed state, but never reopens the turn.
    const last = chat.turns.at(-1);
    const step = last?.steps.findLast((item) => item.callId === action.callId && item.inferred);
    if (last && step) return replaceTurn(chat, replaceStep(last, finishStep(step, action)));
  }
  if (action.phase !== "start" && !runningTurn(chat)) {
    const known = chat.turns.at(-1)?.steps.some((step) => step.callId === action.callId);
    if (known && !chat.turns.at(-1)?.connectionLost) return chat;
  }
  const open = openTurn(chat, action.at);
  if (!open) return chat;
  const { turn } = open;
  const existing = findStep(turn, action.callId, action.toolName);
  const create = (): ToolStep => ({
    id: `${action.callId || "call"}-${turn.steps.length}`,
    callId: action.callId,
    toolName: action.toolName,
    args: action.args ?? {},
    state: "running",
    startedAt: action.at,
  });

  if (action.phase === "start") {
    if (existing && isOpen(existing) && !existing.provisional) return open.chat;
    const next =
      existing?.provisional && isOpen(existing)
        ? replaceStep(turn, {
            ...existing,
            callId: action.callId,
            args: action.args ?? existing.args,
            provisional: undefined,
          })
        : {
            ...turn,
            // Text before and after a tool call are separate paragraphs.
            answer: turn.answer && !turn.answer.endsWith("\n") ? `${turn.answer}\n\n` : turn.answer,
            steps: [...turn.steps, create()],
          };
    return replaceTurn(open.chat, next);
  }

  const step = existing ?? create();
  const updated: ToolStep =
    action.phase === "result"
      ? finishStep(step, action)
      : isOpen(step)
        ? { ...step, callId: action.callId, state: "running", executedAt: action.at }
        : step;
  return replaceTurn(
    open.chat,
    existing ? replaceStep(turn, updated) : { ...turn, steps: [...turn.steps, updated] }
  );
}

function applyApprovalRequest(
  chat: SessionChat,
  approval: ApprovalRecord,
  at: number
): SessionChat {
  if (chat.turns.some((turn) => turn.steps.some((step) => step.approvalId === approval.id))) {
    return chat;
  }
  // Workflow and subagent approvals have no conversation of their own.
  const running = runningTurn(chat);
  if (!running && approval.source !== "agent.prompt") return chat;
  const open = running ? { chat, turn: running } : openTurn(chat, at);
  if (!open) return chat;
  const waiting = {
    state: "waiting" as const,
    approvalId: approval.id,
    approvalSummary: approval.summary,
    ...(approval.capability ? { capability: approval.capability } : {}),
  };
  const step = open.turn.steps.find(
    (item) => item.toolName === approval.toolName && item.state === "running" && !item.executedAt
  );
  if (step) return replaceTurn(open.chat, replaceStep(open.turn, { ...step, ...waiting }));
  return replaceTurn(open.chat, {
    ...open.turn,
    steps: [
      ...open.turn.steps,
      {
        id: `approval-${approval.id}`,
        callId: "",
        toolName: approval.toolName,
        // The approval card shows the arguments.
        args: {},
        startedAt: at,
        provisional: true,
        ...waiting,
      },
    ],
  });
}

function resolveApproval(step: ToolStep, status: string, at: number): ToolStep {
  if (status === "approved") return { ...step, state: "running", approved: true };
  if (status === "cancelled") return { ...step, state: "cancelled", endedAt: at };
  return {
    ...step,
    state: "blocked",
    approved: false,
    endedAt: at,
    code: "APPROVAL_REQUIRED",
    reason:
      status === "expired"
        ? "Nobody answered the approval request in time."
        : "The operator denied this request.",
  };
}

/* Reducer --------------------------------------------------------------- */

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "reset":
      return EMPTY_CHAT;

    case "transcript/loaded":
      return updateSession(state, action.sessionId, (chat) =>
        applyTranscript(chat, action.entries)
      );

    case "draft/changed":
      return updateSession(state, action.sessionId, (chat) => ({
        ...chat,
        draft: { ...chat.draft, ...action.patch },
      }));

    case "failure/dismissed":
      return updateSession(state, action.sessionId, (chat) =>
        chat.failedSend ? { ...chat, failedSend: undefined } : chat
      );

    case "turn/started":
      return updateSession(state, action.sessionId, (chat) => {
        const { input } = action;
        const failedId = chat.failedSend?.turnId;
        // A retry replaces the attempt it repeats, unless the gateway saved that one.
        const turns = chat.turns.filter(
          (turn) =>
            !(
              turn.id === failedId &&
              turn.savedIndex === undefined &&
              turn.steps.length === 0 &&
              turn.user?.text === input.text
            )
        );
        const sentDraft = chat.draft.text.trim() === input.text;
        return {
          ...chat,
          failedSend: undefined,
          sending: { ...input, turnId: action.turnId },
          draft: sentDraft ? { ...chat.draft, text: "", images: [] } : chat.draft,
          turns: [
            ...turns,
            newTurn({
              id: action.turnId,
              local: true,
              startedAt: action.at,
              baseline: chat.savedCount,
              user: {
                text: input.text,
                imageCount: input.images.length,
                timestamp: new Date(action.at).toISOString(),
              },
            }),
          ],
        };
      });

    case "turn/settled":
      return updateSession(state, action.sessionId, (chat) => {
        const turn = chat.turns.find((item) => item.id === action.turnId);
        if (!turn) return chat;
        const { result, at } = action;
        const cancelled = result.cancelled === true || result.stopReason === "cancelled";
        const settled = settleSteps(turn.steps, result, cancelled, at);
        const failed = result.stopReason === "provider_error";
        const reason = result.output.trim() || "The model provider failed.";
        const next = replaceTurn(chat, {
          ...turn,
          status: cancelled ? "cancelled" : failed ? "failed" : "completed",
          stopping: undefined,
          // For these outcomes the gateway's output is a status message, not an answer.
          answer: cancelled || failed ? turn.answer : result.output || turn.answer,
          error: failed ? reason : undefined,
          steps: settled.steps,
          notices: settled.unmatched,
          verifications: result.verifications?.length ? result.verifications : turn.verifications,
          citations: result.manifest?.citations ?? turn.citations,
          regulatoryPassed: result.regulatoryPassed,
          usage: result.usage,
          durationMs: result.durationMs ?? at - turn.startedAt,
          endedAt: at,
        });
        return failed
          ? restoreSend(next, turn.id, `Message not completed: ${reason}`)
          : { ...next, sending: undefined };
      });

    case "turn/failed":
      return updateSession(state, action.sessionId, (chat) => {
        const turn = chat.turns.find((item) => item.id === action.turnId);
        if (!turn) return chat;
        const failed = replaceTurn(chat, {
          ...turn,
          status: "failed",
          stopping: undefined,
          error: action.message,
          connectionLost: action.connectionLost || undefined,
          steps: settleSteps(turn.steps, {}, true, action.at).steps,
          endedAt: action.at,
        });
        return restoreSend(failed, action.turnId, action.message);
      });

    case "turn/stopping":
      return updateSession(state, action.sessionId, (chat) => {
        const turn = runningTurn(chat);
        return turn ? replaceTurn(chat, { ...turn, stopping: action.stopping }) : chat;
      });

    case "turn/cancelled":
      return updateSession(state, action.sessionId, (chat) => {
        const turn = runningTurn(chat);
        if (!turn) return chat;
        // The RPC response still follows for local turns and carries the details.
        if (turn.local) return replaceTurn(chat, { ...turn, stopping: true });
        return replaceTurn(chat, {
          ...turn,
          status: "cancelled",
          stopping: undefined,
          steps: settleSteps(turn.steps, {}, true, action.at).steps,
          endedAt: action.at,
        });
      });

    case "delta":
      return updateSession(state, action.sessionId, (chat) => {
        const open = action.delta ? openTurn(chat, action.at) : null;
        if (!open) return chat;
        return replaceTurn(open.chat, { ...open.turn, answer: open.turn.answer + action.delta });
      });

    case "tool":
      return updateSession(state, action.sessionId, (chat) => applyTool(chat, action));

    case "verdict":
      return updateSession(state, action.sessionId, (chat) => {
        const turn = runningTurn(chat);
        if (!turn) return chat;
        return replaceTurn(chat, {
          ...turn,
          verifications: [...turn.verifications, action.verdict],
        });
      });

    case "approval/requested":
      return updateSession(state, action.approval.sessionId ?? "", (chat) =>
        applyApprovalRequest(chat, action.approval, action.at)
      );

    case "approval/resolved": {
      for (const [sessionId, chat] of Object.entries(state.sessions)) {
        for (const turn of chat.turns) {
          const step = turn.steps.find((item) => item.approvalId === action.approvalId);
          if (!step) continue;
          if (!isOpen(step)) return state;
          return updateSession(state, sessionId, () =>
            replaceTurn(chat, replaceStep(turn, resolveApproval(step, action.status, action.at)))
          );
        }
      }
      return state;
    }

    case "file/changed":
      return updateSession(state, action.sessionId, (chat) => {
        const turn = runningTurn(chat);
        if (!turn || turn.files.some((file) => file.snapshotId === action.change.snapshotId)) {
          return chat;
        }
        return replaceTurn(chat, { ...turn, files: [...turn.files, action.change] });
      });

    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/* Verification ---------------------------------------------------------- */

const CHIP_BY_STATUS: Record<string, VerdictChip> = {
  pass: "PASS",
  repaired: "REPAIRED",
  post_check_fail: "POST-CHECK FAIL",
};
const CHIP_ORDER: VerdictChip[] = ["PASS", "REPAIRED", "FAIL", "POST-CHECK FAIL"];

/** The least favourable final result in a turn. Repaired attempts do not count against it. */
export function turnVerdict(
  verifications: readonly VerificationShape[]
): { chip: VerdictChip; reasons: string[] } | null {
  const latest = new Map<string, VerificationShape>();
  verifications.forEach((item, index) => latest.set(item.proposalId ?? `#${index}`, item));
  const superseded = new Set(
    verifications.flatMap((item) =>
      item.parentProposalId && item.parentProposalId !== item.proposalId
        ? [item.parentProposalId]
        : []
    )
  );
  let worst: { chip: VerdictChip; reasons: string[] } | null = null;
  for (const [id, item] of latest) {
    if (superseded.has(id)) continue;
    const chip = CHIP_BY_STATUS[item.status] ?? "FAIL";
    if (!worst || CHIP_ORDER.indexOf(chip) > CHIP_ORDER.indexOf(worst.chip)) {
      worst = { chip, reasons: item.reasons };
    }
  }
  return worst;
}

export function threadKey(botId: string, sessionId?: string) {
  return JSON.stringify([botId, sessionId]);
}

export function turnOrigin(turn: { routine?: boolean; cancelled?: boolean }) {
  return [turn.routine && "Routine", turn.cancelled && "Stopped"].filter(Boolean).join(" · ");
}
