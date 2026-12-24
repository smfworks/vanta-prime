import { describe, expect, it } from "vitest";
import {
  EMPTY_CHAT,
  NO_RESULT_REASON,
  chatReducer,
  runningTurn,
  sessionChat,
  turnVerdict,
  turnOrigin,
  type ChatAction,
  type ChatState,
  type PromptInput,
} from "../chatStore.js";
import type { ApprovalRecord, PromptResult, TranscriptEntry } from "../types.js";

const run = (actions: ChatAction[], from: ChatState = EMPTY_CHAT): ChatState =>
  actions.reduce(chatReducer, from);

const input = (text: string): PromptInput => ({ text, images: [], agentId: "" });
const start = (sessionId: string, turnId: string, text: string, at = 1_000): ChatAction => ({
  type: "turn/started",
  sessionId,
  turnId,
  input: input(text),
  at,
});
const settle = (
  sessionId: string,
  turnId: string,
  result: Partial<PromptResult> = {},
  at = 5_000
): ChatAction => ({
  type: "turn/settled",
  sessionId,
  turnId,
  result: { output: "done", ...result },
  at,
});
const fail = (sessionId: string, turnId: string, connectionLost = false): ChatAction => ({
  type: "turn/failed",
  sessionId,
  turnId,
  message: "It broke.",
  connectionLost,
  at: 4_000,
});
const tool = (
  sessionId: string,
  phase: "start" | "progress" | "result",
  callId: string,
  extra: Partial<Extract<ChatAction, { type: "tool" }>> = {}
): ChatAction => ({
  type: "tool",
  sessionId,
  phase,
  callId,
  toolName: "fs_read",
  at: 2_000,
  ...extra,
});
const delta = (sessionId: string, text: string, at = 2_000): ChatAction => ({
  type: "delta",
  sessionId,
  delta: text,
  at,
});
let clock = 0;
const saved = (role: TranscriptEntry["role"], content: string): TranscriptEntry => ({
  sessionId: "a",
  role,
  content,
  timestamp: new Date(Date.UTC(2026, 0, 1) + clock++ * 1_000).toISOString(),
});
const loaded = (sessionId: string, entries: TranscriptEntry[]): ChatAction => ({
  type: "transcript/loaded",
  sessionId,
  entries,
});
const approval = (over: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
  id: "ap-1",
  toolName: "fs_read",
  args: { path: "notes.txt" },
  summary: "Read notes.txt",
  riskLevel: "medium",
  sessionId: "a",
  source: "agent.prompt",
  ...over,
});
const lines = (state: ChatState, sessionId = "a"): string[] =>
  sessionChat(state, sessionId).turns.flatMap((turn) => [
    ...(turn.user ? [`you:${turn.user.text}`] : []),
    ...(turn.answer ? [`vanta:${turn.answer}`] : []),
  ]);
const steps = (state: ChatState, sessionId = "a") =>
  sessionChat(state, sessionId).turns.at(-1)!.steps;

describe("transcript order", () => {
  it("shows each message once, oldest first, before and after a reload", () => {
    const history = [saved("user", "one"), saved("assistant", "first")];
    const expected = ["you:one", "vanta:first", "you:two", "vanta:second"];
    const live = run([
      loaded("a", history),
      start("a", "t1", "two"),
      delta("a", "sec"),
      delta("a", "ond"),
      settle("a", "t1", { output: "second", durationMs: 1_200, usage: { totalTokens: 9 } }),
    ]);
    expect(lines(live)).toEqual(expected);

    const page = [...history, saved("user", "two"), saved("assistant", "second")];
    const refreshed = run([loaded("a", page), loaded("a", page)], live);
    expect(lines(refreshed)).toEqual(expected);
    // Reloading the transcript keeps the details only the live turn knew.
    expect(sessionChat(refreshed, "a").turns.at(-1)).toMatchObject({
      id: "t1",
      durationMs: 1_200,
      usage: { totalTokens: 9 },
    });
    expect(lines(run([loaded("a", page)]))).toEqual(expected);
  });

  it("keeps repeated prompts apart and does not match an older identical one", () => {
    const history = [saved("user", "again"), saved("assistant", "old")];
    const running = run([loaded("a", history), start("a", "t1", "again"), loaded("a", history)]);
    expect(lines(running)).toEqual(["you:again", "vanta:old", "you:again"]);
    // The same holds when the prompt was sent before history arrived.
    expect(lines(run([start("a", "t1", "again"), loaded("a", history)]))).toEqual([
      "you:again",
      "vanta:old",
      "you:again",
    ]);
  });

  it("matches a saved message that the gateway redacted, and shows the redacted text", () => {
    const state = run([
      loaded("a", []),
      start("a", "t1", "use token hunter2"),
      settle("a", "t1"),
      loaded("a", [saved("user", "use token [REDACTED]"), saved("assistant", "done")]),
    ]);
    expect(lines(state)).toEqual(["you:use token [REDACTED]", "vanta:done"]);
  });

  it("shows saved images as a count and a saved cancellation as a status", () => {
    const state = run([
      loaded("a", [
        saved("user", "look\n[image mimeType=image/png bytes=70 sha256=abc]"),
        saved("assistant", "Turn cancelled."),
        saved("user", "next"),
        saved("assistant", "ok"),
      ]),
    ]);
    expect(lines(state)).toEqual(["you:look", "you:next", "vanta:ok"]);
    expect(sessionChat(state, "a").turns[0]).toMatchObject({
      status: "cancelled",
      user: { imageCount: 1 },
    });
  });

  it("picks up a turn that was already running when the page loaded", () => {
    const question = saved("user", "slow");
    const state = run([loaded("a", [question]), delta("a", "par"), delta("a", "tial")]);
    expect(lines(state)).toEqual(["you:slow", "vanta:partial"]);
    expect(runningTurn(sessionChat(state, "a"))).toMatchObject({ local: false });
    const done = run([loaded("a", [question, saved("assistant", "partial answer")])], state);
    expect(lines(done)).toEqual(["you:slow", "vanta:partial answer"]);
    expect(runningTurn(sessionChat(done, "a"))).toBeUndefined();
  });

  it("answers a saved question in place when a later load has the reply", () => {
    const question = saved("user", "q");
    const state = run([
      loaded("a", [question]),
      loaded("a", [question, saved("assistant", "r"), saved("assistant", "extra")]),
    ]);
    expect(lines(state)).toEqual(["you:q", "vanta:r", "vanta:extra"]);
    expect(sessionChat(state, "a").turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
  });
});

describe("tool steps", () => {
  it("moves through start, approval, execution and result", () => {
    let state = run([
      start("a", "t1", "read"),
      tool("a", "start", "c1", { args: { path: "notes.txt" } }),
    ]);
    expect(steps(state)[0]).toMatchObject({ state: "running", args: { path: "notes.txt" } });
    state = run([{ type: "approval/requested", approval: approval(), at: 2_100 }], state);
    expect(steps(state)[0]).toMatchObject({ state: "waiting", approvalId: "ap-1" });
    state = run(
      [
        { type: "approval/resolved", approvalId: "ap-1", status: "approved", at: 2_200 },
        tool("a", "progress", "c1", { at: 2_300 }),
        tool("a", "result", "c1", { result: "hello", at: 2_500 }),
      ],
      state
    );
    expect(steps(state)).toHaveLength(1);
    expect(steps(state)[0]).toMatchObject({
      state: "completed",
      approved: true,
      output: "hello",
      executedAt: 2_300,
      endedAt: 2_500,
    });
  });

  it("settles steps without a result from blockedTools and toolErrors", () => {
    const state = run([
      start("a", "t1", "work"),
      tool("a", "start", "c1", { toolName: "shell_exec" }),
      tool("a", "start", "c2"),
      tool("a", "result", "c2", { error: "missing file" }),
      tool("a", "start", "c3"),
      tool("a", "start", "c4", { toolName: "made_up" }),
      settle("a", "t1", {
        blockedTools: [
          { toolName: "shell_exec", code: "CAPABILITY_DISABLED", reason: "Shell is off." },
          { toolName: "web_fetch", code: "CAPABILITY_DISABLED", reason: "Network is off." },
        ],
        toolErrors: [
          { toolName: "fs_read", message: "missing file" },
          { toolName: "fs_read", message: "timed out" },
        ],
      }),
    ]);
    expect(steps(state).map((step) => [step.state, step.error ?? step.reason])).toEqual([
      ["blocked", "Shell is off."],
      ["failed", "missing file"],
      ["failed", "timed out"],
      ["failed", NO_RESULT_REASON],
    ]);
    // A block without a visible step is still reported.
    expect(sessionChat(state, "a").turns[0]!.notices.map((item) => item.toolName)).toEqual([
      "web_fetch",
    ]);
  });

  it("marks a denied approval as blocked at once and keeps it through the end of the turn", () => {
    const denied = run([
      start("a", "t1", "read"),
      tool("a", "start", "c1"),
      { type: "approval/requested", approval: approval(), at: 2_100 },
      { type: "approval/resolved", approvalId: "ap-1", status: "denied", at: 2_200 },
    ]);
    expect(steps(denied)[0]).toMatchObject({ state: "blocked", approved: false });
    const ended = run(
      [
        settle("a", "t1", {
          blockedTools: [{ toolName: "fs_read", code: "APPROVAL_REQUIRED", reason: "Read" }],
        }),
      ],
      denied
    );
    expect(steps(ended)[0]).toMatchObject({
      state: "blocked",
      reason: "The operator denied this request.",
      endedAt: 2_200,
    });
    expect(sessionChat(ended, "a").turns[0]!.notices).toEqual([]);
  });

  it("applies a late result without reopening the turn", () => {
    const ended = run([start("a", "t1", "x"), tool("a", "start", "c1"), settle("a", "t1")]);
    expect(steps(ended)[0]).toMatchObject({ state: "failed", inferred: true });
    const late = run(
      [
        tool("a", "progress", "c1", { at: 5_100 }),
        tool("a", "result", "c1", { result: "late", at: 5_200 }),
        tool("a", "result", "c1", { error: "duplicate", at: 5_300 }),
      ],
      ended
    );
    expect(steps(late)[0]).toMatchObject({ state: "completed", output: "late" });
    expect(sessionChat(late, "a").turns).toHaveLength(1);
    expect(runningTurn(sessionChat(late, "a"))).toBeUndefined();
  });

  it("gives repeated call ids their own steps", () => {
    const state = run([
      start("a", "t1", "x"),
      tool("a", "start", "call_0"),
      tool("a", "result", "call_0", { result: "1" }),
      tool("a", "start", "call_0"),
      tool("a", "result", "call_0", { result: "2" }),
    ]);
    expect(steps(state).map((step) => step.output)).toEqual(["1", "2"]);
    expect(new Set(steps(state).map((step) => step.id)).size).toBe(2);
  });

  it("shows an approval that was already pending when the page loaded", () => {
    const state = run([
      { type: "approval/requested", approval: approval(), at: 1_000 },
      { type: "approval/requested", approval: approval(), at: 1_001 },
      loaded("a", [saved("user", "read it")]),
      { type: "approval/resolved", approvalId: "ap-1", status: "approved", at: 1_100 },
      tool("a", "result", "real-id", { result: "ok" }),
    ]);
    expect(sessionChat(state, "a").turns).toHaveLength(1);
    expect(lines(state)).toEqual(["you:read it"]);
    expect(steps(state)).toHaveLength(1);
    expect(steps(state)[0]).toMatchObject({ state: "completed", output: "ok" });
  });
});

describe("concurrent sessions", () => {
  it("never mixes text, steps or drafts between sessions", () => {
    const state = run([
      { type: "draft/changed", sessionId: "a", patch: { text: "draft a" } },
      start("b", "tb", "for b"),
      start("a", "ta", "for a"),
      delta("a", "A1"),
      delta("b", "B1"),
      tool("b", "start", "c1"),
      delta("a", "A2"),
      settle("b", "tb", { output: "B-final" }),
    ]);
    expect(lines(state, "a")).toEqual(["you:for a", "vanta:A1A2"]);
    expect(lines(state, "b")).toEqual(["you:for b", "vanta:B-final"]);
    expect(steps(state, "a")).toEqual([]);
    expect(sessionChat(state, "a").draft.text).toBe("draft a");
    expect(sessionChat(state, "b").draft.text).toBe("");
  });

  it("stops only the session where stop was used", () => {
    const both = run([
      start("a", "ta", "x"),
      start("b", "tb", "y"),
      tool("a", "start", "c1"),
      tool("b", "start", "c1"),
      delta("a", "partial"),
    ]);
    const stopped = run(
      [
        { type: "turn/stopping", sessionId: "a", stopping: true },
        { type: "turn/cancelled", sessionId: "a", at: 3_000 },
        settle("a", "ta", { output: "Turn cancelled.", cancelled: true }, 3_100),
        delta("a", " trailing", 3_200),
      ],
      both
    );
    expect(sessionChat(stopped, "a").turns).toHaveLength(1);
    expect(sessionChat(stopped, "a").turns[0]).toMatchObject({
      status: "cancelled",
      answer: "partial",
    });
    expect(steps(stopped, "a")[0]!.state).toBe("cancelled");
    expect(stopped.sessions.b).toBe(both.sessions.b);
    expect(runningTurn(sessionChat(stopped, "b"))?.id).toBe("tb");
  });
});

describe("failed sends", () => {
  const image = { id: "i1", name: "pasted.png", dataUri: "data:image/png;base64,AA==" };

  it("restores the text and images, and a retry does not repeat the message", () => {
    const failed = run([
      loaded("a", []),
      { type: "draft/changed", sessionId: "a", patch: { text: "send me", images: [image] } },
      {
        type: "turn/started",
        sessionId: "a",
        turnId: "t1",
        input: { text: "send me", images: [image], agentId: "" },
        at: 1_000,
      },
    ]);
    expect(sessionChat(failed, "a").draft).toMatchObject({ text: "", images: [] });
    const after = run([fail("a", "t1")], failed);
    expect(sessionChat(after, "a")).toMatchObject({
      draft: { text: "send me", images: [image] },
      failedSend: { text: "send me", message: "It broke." },
    });
    const retried = run([start("a", "t2", "send me")], after);
    expect(lines(retried)).toEqual(["you:send me"]);
    expect(sessionChat(retried, "a").failedSend).toBeUndefined();
    expect(sessionChat(retried, "a").draft.text).toBe("");
  });

  it("treats a provider error as a failed send, not as an answer", () => {
    const state = run([
      loaded("a", []),
      start("a", "t1", "hi"),
      settle("a", "t1", { output: "provider offline", stopReason: "provider_error" }),
      loaded("a", [saved("user", "hi"), saved("assistant", "provider offline")]),
    ]);
    expect(lines(state)).toEqual(["you:hi"]);
    expect(sessionChat(state, "a").turns[0]).toMatchObject({
      status: "failed",
      error: "provider offline",
    });
    expect(sessionChat(state, "a")).toMatchObject({
      draft: { text: "hi" },
      failedSend: { text: "hi", message: "Message not completed: provider offline" },
    });
  });

  it("keeps newer typing and leaves other sessions alone", () => {
    const state = run([
      { type: "draft/changed", sessionId: "b", patch: { text: "other" } },
      start("a", "t1", "first"),
      { type: "draft/changed", sessionId: "a", patch: { text: "newer" } },
      fail("a", "t1"),
    ]);
    expect(sessionChat(state, "a").draft.text).toBe("newer");
    expect(sessionChat(state, "a").failedSend?.text).toBe("first");
    expect(sessionChat(state, "b")).toMatchObject({ draft: { text: "other" } });
    expect(sessionChat(state, "b").failedSend).toBeUndefined();
  });

  it("withdraws the retry when the gateway turns out to have answered", () => {
    const dropped = run([loaded("a", []), start("a", "t1", "hi"), fail("a", "t1", true)]);
    expect(sessionChat(dropped, "a").draft.text).toBe("hi");
    const state = run([loaded("a", [saved("user", "hi"), saved("assistant", "hello")])], dropped);
    expect(lines(state)).toEqual(["you:hi", "vanta:hello"]);
    expect(sessionChat(state, "a").failedSend).toBeUndefined();
    expect(sessionChat(state, "a").draft.text).toBe("");
    expect(sessionChat(state, "a").turns[0]!.status).toBe("completed");
  });
});

describe("verification", () => {
  it("keeps the result on the turn and reports the least favourable outcome", () => {
    const check = (proposalId: string, status: string, parentProposalId?: string) => ({
      proposalId,
      parentProposalId,
      toolName: "fs_write",
      status,
      reasons: [status],
    });
    expect(turnVerdict([])).toBeNull();
    expect(turnVerdict([check("1", "fail"), check("2", "repaired", "1")])?.chip).toBe("REPAIRED");
    expect(turnVerdict([check("1", "exhausted"), check("2", "pass")])?.chip).toBe("FAIL");
    expect(turnVerdict([check("1", "pass"), check("1", "post_check_fail")])?.chip).toBe(
      "POST-CHECK FAIL"
    );
    const state = run([
      loaded("a", []),
      start("a", "t1", "write"),
      { type: "verdict", sessionId: "a", verdict: check("1", "pass") },
      settle("a", "t1"),
      loaded("a", [saved("user", "write"), saved("assistant", "done")]),
    ]);
    expect(sessionChat(state, "a").turns[0]!.verifications).toHaveLength(1);
  });
});

import { threadKey } from "../chatStore.js";
it("isolates new and existing conversation drafts", () => {
  expect(
    new Set([
      threadKey("alpha"),
      threadKey("beta"),
      threadKey("alpha", "1"),
      threadKey("beta", "1"),
    ]).size
  ).toBe(4);
});
it("labels automated and stopped turns independently", () => {
  expect(turnOrigin({ routine: true, cancelled: true })).toBe("Routine · Stopped");
  expect(turnOrigin({})).toBe("");
});
