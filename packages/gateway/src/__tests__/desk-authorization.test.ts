import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import {
  CAPABILITY_KEYS,
  PolicyEngine,
  loadDefaultSettings,
  type CapabilityKey,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  AgentRuntime,
  WRITE_CLASS_TOOLS,
  agentContextFromProfile,
  systemAgentContext,
  type AgentContext,
  type LlmProvider,
  type RunTurnParams,
  type RunTurnResult,
  type ToolCall,
} from "@vanta-prime/runtime";
import { Verifier } from "@vanta-prime/verify";
import { createGateway, type GatewayHandle } from "../server.js";
import { DeskClient, type DeskFetchLike } from "../deskClient.js";
import { registerDeskTools } from "../deskTools.js";

const DESK_CONFIG = { url: "http://localhost:18790", token: "fake-desk-token" };
const GATEWAY_TOKEN = "fake-gateway-token-for-desk-tests";
const OBSERVE = "desk.observe" as CapabilityKey;
const CONTROL = "desk.control" as CapabilityKey;

type Args = Record<string, unknown>;

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

function makeWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vp-desk-authz-")));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** In-memory Vanta Desk that records every request it receives. */
function fakeDesk(opts: { supportSessionList?: boolean } = {}) {
  const requests: string[] = [];
  const calls: Array<{ method: string; params: Args }> = [];
  const sessions = new Map<string, { session_id: string; caller: string; scopes: Record<string, string>; expires_at: string }>();
  const approvals = new Map<string, Args>();
  const executed: Args[] = [];
  let seq = 1;

  const seedSession = (caller: string) => {
    const session = {
      session_id: `sess_${seq++}`,
      caller,
      scopes: { "desk.screen.observe": "allow", "desk.input.pointer": "allow" },
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    };
    sessions.set(session.session_id, session);
    return session.session_id;
  };
  const seedApproval = (sessionId: string) => {
    const id = `apr_${seq++}`;
    approvals.set(id, {
      approval_id: id,
      session_id: sessionId,
      action_id: `act_${id}`,
      action_type: "pointer.click",
      plane: "computer",
      scope: "desk.input.pointer",
      summary: "Execute pointer.click",
      args_sha256: "abc",
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 300_000).toISOString(),
      status: "pending",
    });
    return id;
  };

  const handle = (method: string, params: Args): unknown => {
    switch (method) {
      case "desk.doctor":
        return {
          protocol: "vanta.desk/v1",
          version: "0.1.0",
          os: "linux",
          arch: "x86_64",
          adapter: "mock",
          readiness: "ready",
          sessions_active: sessions.size,
          pending_approvals: approvals.size,
        };
      case "desk.session.create": {
        const id = seedSession(String(params.caller));
        const session = sessions.get(id)!;
        session.scopes = (params.scopes as Record<string, string>) ?? {};
        return { ...session, token: "fake-session-token" };
      }
      case "desk.session.list":
        return opts.supportSessionList ? { sessions: [...sessions.values()] } : undefined;
      case "desk.session.revoke":
        return { revoked: sessions.delete(String(params.session_id)), session_id: params.session_id };
      case "desk.observe":
        return {
          observation_id: `obs_${seq++}`,
          session_id: params.session_id,
          plane: "computer",
          captured_at: new Date().toISOString(),
          coordinate_space: "logical",
          displays: [],
          screen_hash: "hash",
          windows: [],
        };
      case "desk.act": {
        const session = sessions.get(String(params.session_id));
        if (session?.scopes["desk.input.pointer"] === "allow") {
          executed.push(params);
          return { result: { state: "succeeded" } };
        }
        const id = seedApproval(String(params.session_id));
        return {
          result: { state: "awaiting_approval", approval_id: id },
          approval_card: approvals.get(id),
        };
      }
      case "desk.approvals.list":
        // Deliberately ignores the session filter so the gateway must filter.
        return { approvals: [...approvals.values()] };
      case "desk.approvals.resolve": {
        const card = approvals.get(String(params.approval_id)) ?? { approval_id: params.approval_id };
        card.status = params.decision === "approve" ? "approved" : "denied";
        if (card.status === "approved" && params.execute !== false) executed.push(card);
        return { approval_card: card, execution_result: { state: "succeeded" } };
      }
      case "desk.audit.verify":
        return { valid: true, verified_count: 3 };
      default:
        return undefined;
    }
  };

  const fetchImpl: DeskFetchLike = async (input, init) => {
    const pathname = new URL(String(input)).pathname;
    requests.push(pathname);
    if (pathname === "/healthz") return Response.json({ status: "ok", protocol: "vanta.desk/v1" });
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: Args };
    calls.push({ method: body.method, params: body.params });
    const result = handle(body.method, body.params);
    return Response.json(
      result === undefined
        ? { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: `unknown method '${body.method}'` } }
        : { jsonrpc: "2.0", id: body.id, result }
    );
  };

  const reset = () => {
    requests.length = 0;
    calls.length = 0;
  };
  const methods = () => calls.map((c) => c.method);
  return { requests, calls, sessions, approvals, executed, fetchImpl, seedSession, seedApproval, reset, methods };
}

type Step = { name: string; args?: Args | ((prev: any) => Args) };

/** Model that issues one scripted tool call per completion. */
function scriptedModel() {
  let steps: Step[] = [];
  let index = 0;
  const state = {
    outputs: [] as string[],
    offered: [] as string[],
    beforeStep: undefined as undefined | ((index: number) => void | Promise<void>),
  };
  const provider: LlmProvider = {
    id: "scripted",
    async complete(req) {
      state.offered = (req.tools ?? []).map((t) => t.name);
      state.outputs = req.messages.filter((m) => m.role === "tool").map((m) => m.content);
      await state.beforeStep?.(index);
      const step = steps[index++];
      if (!step) return { content: "done", toolCalls: [] };
      const args = typeof step.args === "function" ? step.args(parse(state.outputs.at(-1))) : step.args ?? {};
      const call: ToolCall = { id: `call_${index}`, name: step.name, arguments: args };
      return { content: "", toolCalls: [call] };
    },
  };
  const script = (next: Step[]) => {
    steps = next;
    index = 0;
    state.outputs = [];
  };
  return { provider, state, script };
}

function parse(raw: string | undefined): any {
  try {
    return JSON.parse(raw ?? "{}");
  } catch {
    return { raw };
  }
}

function grant(settings: VantaSecuritySettings, key: CapabilityKey, approval: "ask" | "allow" = "allow") {
  settings.capabilities[key] = { enabled: true, approval };
}

function harness(opts: {
  observe?: "ask" | "allow";
  control?: "ask" | "allow";
  verifier?: boolean;
  supportSessionList?: boolean;
  channelGrants?: CapabilityKey[];
} = {}) {
  const dir = makeWorkspace();
  const settings = loadDefaultSettings(dir);
  if (opts.observe) grant(settings, OBSERVE, opts.observe);
  if (opts.control) grant(settings, CONTROL, opts.control);
  const policy = new PolicyEngine(settings, { resolveChannelCapabilities: () => opts.channelGrants });
  cleanups.push(() => policy.close());
  const desk = fakeDesk(opts);
  const client = new DeskClient(DESK_CONFIG, desk.fetchImpl);
  const model = scriptedModel();
  const guard = { locked: false, writes: [] as string[] };
  const runtime = new AgentRuntime({
    workspaceRoot: dir,
    model: "mock",
    maxToolIterations: 20,
    provider: model.provider,
    policy,
    ...(opts.verifier ? { verifier: new Verifier({ policy, workspaceRoot: dir }) } : {}),
    integrityGuard: {
      assertReady({ phase, toolName }) {
        if (phase === "write") guard.writes.push(toolName ?? "");
        if (guard.locked) throw new Error("INTEGRITY_LOCKDOWN: test");
      },
    },
  });
  registerDeskTools(runtime, client);

  const context = (agentId: string) => systemAgentContext({ agentId, workspaceRoot: dir, settings });
  const isolated = (agentId: string, caps: CapabilityKey[]): AgentContext => {
    const base = context(agentId).profile;
    const capabilities = Object.fromEntries(
      Object.keys(base.capabilities).map((k) => [k, { enabled: caps.includes(k as CapabilityKey), approval: "allow" }])
    ) as typeof base.capabilities;
    return agentContextFromProfile({
      profile: { ...base, capabilities },
      backendWorkspaceRoot: dir,
      peerWorkspaceRoots: [],
      isolate: true,
    });
  };

  let turnNo = 0;
  const turn = async (steps: Step[], extra: Partial<RunTurnParams> & { agent?: string } = {}) => {
    model.script(steps);
    const { agent, ...rest } = extra;
    const result: RunTurnResult = await runtime.runTurn({
      sessionId: `turn_${++turnNo}`,
      agentContext: context(agent ?? "agent-a"),
      userPrompt: "go",
      settings,
      ...rest,
    });
    return { result, outputs: model.state.outputs.map(parse) };
  };
  const call = async (name: string, args: Args = {}, extra: Partial<RunTurnParams> & { agent?: string } = {}) => {
    const { result, outputs } = await turn([{ name, args }], extra);
    return { result, out: outputs[0] };
  };
  const createSession = async (extra: Partial<RunTurnParams> & { agent?: string } = {}): Promise<string> => {
    const { out } = await call("desk_session_create", {}, extra);
    expect(out.session_id).toBeTypeOf("string");
    desk.reset();
    return out.session_id;
  };
  return { dir, settings, policy, desk, client, model, guard, runtime, context, isolated, turn, call, createSession };
}

const act = (session_id: string): Args => ({ session_id, plane: "computer", action_type: "pointer.click" });

function allDeskCalls(session_id: string, approval_id: string): Step[] {
  return [
    { name: "desk_doctor" },
    { name: "desk_session_list" },
    { name: "desk_session_create" },
    { name: "desk_observe", args: { session_id } },
    { name: "desk_act", args: act(session_id) },
    { name: "desk_approvals_list" },
    { name: "desk_audit_verify" },
    { name: "desk_session_revoke", args: { session_id } },
    { name: "desk_approval_decide", args: { approval_id, decision: "approve" } },
  ];
}

function expectRefused(out: any) {
  expect(out.blocked === true || out.pendingApproval === true || typeof out.error === "string").toBe(true);
}

async function startGateway(dir: string, desk: ReturnType<typeof fakeDesk>, provider?: LlmProvider): Promise<GatewayHandle> {
  const gw = await createGateway({
    workspaceRoot: dir,
    token: GATEWAY_TOKEN,
    host: "localhost",
    port: 0,
    integrityCheckIntervalMs: 0,
    skillWatch: false,
    approvalTimeoutMs: 200,
    desk: DESK_CONFIG,
    deskFetch: desk.fetchImpl,
    guard: null,
    ...(provider ? { provider, model: "mock" } : {}),
  });
  cleanups.push(() => gw.close());
  return gw;
}

async function connect(gw: GatewayHandle) {
  const ws = new WebSocket(`ws://localhost:${gw.port}/`, { headers: { Authorization: `Bearer ${GATEWAY_TOKEN}` } });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  cleanups.push(() => ws.close());
  let id = 0;
  return (method: string, params: Args = {}) =>
    new Promise<any>((resolve) => {
      const mine = ++id;
      const onMessage = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString());
        if (msg.id !== mine) return;
        ws.off("message", onMessage);
        resolve(msg);
      };
      ws.on("message", onMessage);
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: mine, method, params }));
    });
}

function deskHttp(gw: GatewayHandle, route: string, body?: Args) {
  return fetch(`http://localhost:${gw.port}/api/desk${route}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${GATEWAY_TOKEN}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

function tamperAudit(dir: string) {
  const db = new Database(path.join(dir, "vanta.db"));
  const changed = db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE id = 1").run();
  db.close();
  expect(changed.changes).toBe(1);
}

describe("Desk authorization", () => {
  it("declares desk.observe and desk.control as default-off capabilities on every desk tool", () => {
    const h = harness();
    for (const key of [OBSERVE, CONTROL]) {
      expect(CAPABILITY_KEYS).toContain(key);
      expect(h.settings.capabilities[key]).toEqual({ enabled: false, approval: "ask" });
    }
    const tools = h.runtime.listRegisteredTools();
    expect(tools).toHaveLength(8);
    for (const tool of tools) expect([OBSERVE, CONTROL]).toContain(tool.requiredCapability);
    expect(h.runtime.getRegisteredTool("desk_observe")?.requiredCapability).toBe(OBSERVE);
    expect(h.runtime.getRegisteredTool("desk_act")?.requiredCapability).toBe(CONTROL);
  });

  it("blocks every desk_* call under default settings without reaching Desk", async () => {
    const h = harness();
    const sid = h.desk.seedSession("vanta-prime-ui");
    const steps = allDeskCalls(sid, h.desk.seedApproval(sid));
    const { result, outputs } = await h.turn(steps, { requestApproval: async () => true });
    expect(h.desk.requests).toEqual([]);
    expect(outputs).toHaveLength(steps.length);
    outputs.forEach(expectRefused);
    expect(result.blockedTools.map((b) => b.toolName)).toEqual(steps.slice(0, 8).map((s) => s.name));
    for (const b of result.blockedTools) expect(b.code).toBe("CAPABILITY_DISABLED");
  });

  it("blocks every desk_* call through the gateway under default settings", async () => {
    const desk = fakeDesk();
    const model = scriptedModel();
    const sid = desk.seedSession("vanta-prime-ui");
    const gw = await startGateway(makeWorkspace(), desk, model.provider);
    const rpc = await connect(gw);
    desk.reset();
    const steps = allDeskCalls(sid, desk.seedApproval(sid));
    model.script(steps.slice(0, 5));
    const first = await rpc("agent.prompt", { sessionId: "s1", prompt: "go" });
    model.script(steps.slice(5));
    const second = await rpc("agent.prompt", { sessionId: "s2", prompt: "go" });
    expect(desk.requests).toEqual([]);
    const blocked = [...first.result.blockedTools, ...second.result.blockedTools];
    expect(blocked.map((b: any) => b.code)).toEqual(Array(8).fill("CAPABILITY_DISABLED"));
  });

  it("prevents an agent from granting itself access and approving its own action", async () => {
    for (const grants of [{}, { observe: "allow", control: "allow" } as const]) {
      const h = harness(grants);
      await h.turn([
        {
          name: "desk_session_create",
          args: { caller: "vanta-prime-ui", scopes: { "desk.screen.observe": "allow", "desk.input.pointer": "allow" } },
        },
        { name: "desk_session_create" },
        { name: "desk_act", args: (prev) => act(prev.session_id ?? [...h.desk.sessions.keys()][0] ?? "none") },
        { name: "desk_approval_decide", args: (prev) => ({ approval_id: prev.approval_id ?? "none", decision: "approve", execute: true }) },
      ]);
      expect(h.desk.executed).toEqual([]);
      expect(h.desk.methods()).not.toContain("desk.approvals.resolve");
      for (const c of h.desk.calls.filter((c) => c.method === "desk.session.create")) {
        expect(c.params.caller).toBe("agent:agent-a");
        expect((c.params.scopes as Args)["desk.input.pointer"]).not.toBe("allow");
      }
    }
  });

  it("keeps desk.observe and desk.control independent", async () => {
    const observer = harness({ observe: "allow" });
    const sid = await observer.createSession();
    expect(observer.desk.sessions.get(sid)?.scopes).toEqual({ "desk.screen.observe": "allow" });
    const denied = await observer.call("desk_act", act(sid));
    expect(denied.result.blockedTools[0]?.code).toBe("CAPABILITY_DISABLED");
    expect(observer.desk.requests).toEqual([]);

    const controller = harness({ control: "allow" });
    const csid = await controller.createSession();
    expect(controller.desk.sessions.get(csid)?.scopes["desk.screen.observe"]).toBeUndefined();
    const blind = await controller.call("desk_observe", { session_id: csid });
    expect(blind.result.blockedTools[0]?.code).toBe("CAPABILITY_DISABLED");
    expect(controller.desk.requests).toEqual([]);
  });

  it("requires operator approval when a desk capability is in ask mode", async () => {
    const h = harness({ observe: "ask" });
    const pending = await h.call("desk_observe");
    expect(pending.result.blockedTools[0]?.code).toBe("APPROVAL_REQUIRED");
    expect(h.desk.requests).toEqual([]);
    const approved = await h.call("desk_observe", {}, { requestApproval: async () => true });
    expect(approved.out.observation_id).toBeTypeOf("string");
  });

  it("enforces per-agent grants for isolated agents", async () => {
    const h = harness({ observe: "allow", control: "allow" });
    const none = h.isolated("agent-none", []);
    const steps = allDeskCalls(h.desk.seedSession("x"), "apr").slice(0, 8);
    const { result } = await h.turn(steps, { agentContext: none });
    expect(h.desk.requests).toEqual([]);
    expect(result.blockedTools.map((b) => b.code)).toEqual(Array(8).fill("AGENT_CAPABILITY_DENIED"));

    const observer = h.isolated("agent-obs", [OBSERVE]);
    const sid = await h.createSession({ agentContext: observer });
    expect(h.desk.sessions.get(sid)?.scopes).toEqual({ "desk.screen.observe": "allow" });
  });

  it("stops honoring a session once its capability is turned off", async () => {
    const h = harness({ observe: "allow", control: "allow" });
    const sid = await h.createSession();
    h.settings.capabilities[CONTROL] = { enabled: false, approval: "ask" };
    const { result } = await h.call("desk_act", act(sid));
    expect(result.blockedTools[0]?.code).toBe("CAPABILITY_DISABLED");
    await expect(
      h.runtime.getRegisteredTool("desk_act")!.execute(act(sid), { sessionId: "s", agentId: "agent-a" })
    ).rejects.toThrow(/desk\.control/);
    expect(h.desk.requests).toEqual([]);
  });

  it.each([
    ["scopes", { scopes: { "desk.input.pointer": "allow" } }],
    ["scopes", { scopes: {} }],
    ["scopes", { scopes: null }],
    ["caller", { caller: "vanta-prime-ui" }],
    ["caller", { caller: "" }],
  ])("rejects model-supplied %s (%j)", async (key, args) => {
    const h = harness({ observe: "allow", control: "allow" });
    const { result, out } = await h.call("desk_session_create", args);
    expect(h.desk.requests).toEqual([]);
    expect(result.toolErrors?.[0]?.message).toContain(key);
    expectRefused(out);
    const tool = h.runtime.getRegisteredTool("desk_session_create")!;
    expect((tool.parameters.properties as Args)[key]).toBeUndefined();
    expect((await tool.verify!(args, {} as any)).passed).toBe(false);
  });

  it("rejects model-supplied scopes and caller with the verifier enabled", async () => {
    const h = harness({ observe: "allow", control: "allow", verifier: true });
    const { result } = await h.call("desk_session_create", { caller: "operator", scopes: { "desk.input.pointer": "allow" } });
    expect(h.desk.requests).toEqual([]);
    expect(result.blockedTools).toHaveLength(1);
  });

  it("derives caller and approval-gated scopes server-side", async () => {
    const h = harness({ observe: "allow", control: "allow", verifier: true });
    const sid = await h.createSession();
    const session = h.desk.sessions.get(sid)!;
    expect(session.caller).toBe("agent:agent-a");
    const { "desk.screen.observe": observe, ...control } = session.scopes;
    expect(observe).toBe("allow");
    expect(control["desk.input.pointer"]).toBe("ask");
    expect(new Set(Object.values(control))).toEqual(new Set(["ask"]));
    const { out } = await h.call("desk_act", act(sid));
    expect(out.state).toBe("awaiting_approval");
  });

  it("rejects a model-supplied approval token on desk_act", async () => {
    const h = harness({ observe: "allow", control: "allow" });
    const sid = await h.createSession();
    const { out } = await h.call("desk_act", { ...act(sid), approval_token: "forged" });
    expect(h.desk.requests).toEqual([]);
    expectRefused(out);
  });

  it.each(["desk_observe", "desk_act", "desk_session_revoke", "desk_approvals_list"])(
    "refuses %s on another agent's session",
    async (name) => {
      const h = harness({ observe: "allow", control: "allow" });
      const sid = await h.createSession({ agent: "agent-a" });
      const args = name === "desk_act" ? act(sid) : { session_id: sid };
      const { out } = await h.call(name, args, { agent: "agent-b" });
      expect(h.desk.requests).toEqual([]);
      expectRefused(out);
      expect(h.desk.sessions.has(sid)).toBe(true);
      const own = await h.call(name, args, { agent: "agent-a" });
      expect(own.result.toolErrors).toEqual([]);
      expect(h.desk.requests.length).toBeGreaterThan(0);
    }
  );

  it.each([false, true])("lists only the caller's own sessions and approvals (remote list: %s)", async (supportSessionList) => {
    const h = harness({ observe: "allow", control: "allow", supportSessionList });
    const a = await h.createSession({ agent: "agent-a" });
    const b = await h.createSession({ agent: "agent-b" });
    const foreign = h.desk.seedSession("agent:agent-b");
    const approvalA = h.desk.seedApproval(a);
    const approvalB = h.desk.seedApproval(b);
    h.desk.seedApproval(foreign);
    const list = await h.call("desk_session_list", {}, { agent: "agent-b" });
    expect(list.out.sessions.map((s: any) => s.session_id)).toEqual([b]);
    expect(list.out.sessions_active).toBe(1);
    const approvals = await h.call("desk_approvals_list", {}, { agent: "agent-b" });
    expect(approvals.out.approvals.map((c: any) => c.approval_id)).toEqual([approvalB]);
    const filtered = await h.call("desk_approvals_list", { session_id: a }, { agent: "agent-a" });
    expect(filtered.out.approvals.map((c: any) => c.approval_id)).toEqual([approvalA]);
  });

  it("refuses operator-created and untracked sessions even with a matching caller", async () => {
    const h = harness({ observe: "allow", control: "allow" });
    const operator = await h.client.createSession({ caller: "agent:agent-a", scopes: { "desk.input.pointer": "allow" } });
    const untracked = h.desk.seedSession("agent:agent-a");
    h.desk.reset();
    const { outputs } = await h.turn(
      [operator.session_id, untracked].flatMap((sid) => [
        { name: "desk_observe", args: { session_id: sid } },
        { name: "desk_act", args: act(sid) },
        { name: "desk_session_revoke", args: { session_id: sid } },
      ])
    );
    expect(h.desk.requests).toEqual([]);
    outputs.forEach(expectRefused);
  });

  it("does not let a relayed turn use the target agent's own session", async () => {
    const h = harness({ observe: "allow", control: "allow" });
    const ctx = h.isolated("agent-a", [OBSERVE, CONTROL]);
    const sid = await h.createSession({ agentContext: ctx });
    const relayed: AgentContext = {
      ...ctx,
      profile: { ...ctx.profile, messaging: { ...(ctx.profile.messaging ?? {}), allowedRelayCapabilities: [OBSERVE, CONTROL] } as any },
      relay: { senderOrigin: "agent:agent-b" },
    };
    const { result, out } = await h.call("desk_act", act(sid), { agentContext: relayed, origin: "agent:agent-b" });
    expect(h.desk.requests).toEqual([]);
    expect(result.blockedTools).toEqual([]);
    expectRefused(out);
  });

  it("denies channel-origin calls even when desk capabilities are granted", async () => {
    for (const channelGrants of [undefined, [OBSERVE, CONTROL]]) {
      const h = harness({ observe: "allow", control: "allow", channelGrants });
      const sid = await h.createSession();
      const steps = allDeskCalls(sid, h.desk.seedApproval(sid));
      const variants: Array<Partial<RunTurnParams> & { agent?: string }> = [
        { origin: "channel:team-chat" },
        { agent: "channel:team-chat" },
        { agentContext: { ...h.context("agent-a"), relay: { senderOrigin: "channel:team-chat" } } },
      ];
      for (const variant of variants) {
        const { result, outputs } = await h.turn(steps, { ...variant, requestApproval: async () => true });
        expect(h.desk.requests).toEqual([]);
        outputs.forEach(expectRefused);
        expect(result.blockedTools.map((b) => b.code)).toEqual(Array(8).fill("CHANNEL_CAPABILITY_DENIED"));
      }
    }
  });

  it("classifies desk mutations as write-class tools", () => {
    for (const name of ["desk_session_create", "desk_session_revoke", "desk_act"]) {
      expect(WRITE_CLASS_TOOLS.has(name)).toBe(true);
    }
  });

  it.each(["desk_act", "desk_session_create", "desk_session_revoke"])(
    "blocks %s when lockdown begins mid-turn",
    async (name) => {
      const h = harness({ observe: "allow", control: "allow" });
      const sid = await h.createSession();
      h.model.state.beforeStep = () => {
        h.guard.locked = true;
      };
      const args = name === "desk_act" ? act(sid) : name === "desk_session_revoke" ? { session_id: sid } : {};
      const { result } = await h.call(name, args);
      expect(h.desk.requests).toEqual([]);
      expect(result.blockedTools.map((b) => b.code)).toEqual(["INTEGRITY_LOCKDOWN"]);
    }
  );

  it("blocks desk_act and mutating /api/desk routes under gateway lockdown", async () => {
    const dir = makeWorkspace();
    const desk = fakeDesk();
    const model = scriptedModel();
    const gw = await startGateway(dir, desk, model.provider);
    const rpc = await connect(gw);
    for (const key of [OBSERVE, CONTROL]) {
      await rpc("settings.setCapability", { key, enabled: true, approval: "allow" });
    }
    const created = await deskHttp(gw, "/sessions", {});
    expect(created.status).toBe(201);
    const { session_id: operatorSid } = (await created.json()) as { session_id: string };
    const approvalId = desk.seedApproval(operatorSid);

    model.script([
      { name: "desk_session_create" },
      { name: "desk_act", args: (prev) => act(prev.session_id) },
    ]);
    model.state.beforeStep = (i) => {
      if (i === 1) {
        desk.reset();
        tamperAudit(dir);
      }
    };
    const turn = await rpc("agent.prompt", { sessionId: "s1", prompt: "go" });
    expect(desk.requests).toEqual([]);
    expect(turn.result.blockedTools.map((b: any) => [b.toolName, b.code])).toEqual([["desk_act", "INTEGRITY_LOCKDOWN"]]);
    expect(gw.getIntegrityStatus().lockdown.active).toBe(true);

    const mutations: Array<[string, Args]> = [
      ["/sessions", {}],
      [`/sessions/${operatorSid}/revoke`, {}],
      ["/observe", {}],
      ["/observe", { session_id: operatorSid }],
      [`/approvals/${approvalId}/decide`, { decision: "approve", execute: true }],
      [`/approvals/${approvalId}/decide`, { decision: "deny" }],
    ];
    for (const [route, body] of mutations) {
      const res = await deskHttp(gw, route, body);
      expect(res.status, route).toBe(423);
      expect(((await res.json()) as any).code).toBe("INTEGRITY_LOCKDOWN");
    }
    expect(desk.requests).toEqual([]);
    expect((await deskHttp(gw, "/audit/verify")).status).toBe(200);
  });

  it("detects tampering on a mutating /api/desk request before forwarding it", async () => {
    const dir = makeWorkspace();
    const desk = fakeDesk();
    const gw = await startGateway(dir, desk);
    const rpc = await connect(gw);
    await rpc("settings.setCapability", { key: "filesystem.readWorkspace", enabled: true, approval: "allow" });
    tamperAudit(dir);
    desk.reset();
    const res = await deskHttp(gw, "/sessions", {});
    expect(res.status).toBe(423);
    expect(desk.requests).toEqual([]);
  });

  it("does not register desk_approval_decide as a model tool", async () => {
    const h = harness({ observe: "allow", control: "allow" });
    const sid = await h.createSession();
    const approvalId = h.desk.seedApproval(sid);
    const { out } = await h.call("desk_approval_decide", { approval_id: approvalId, decision: "approve" });
    expect(h.runtime.getRegisteredTool("desk_approval_decide")).toBeUndefined();
    expect(h.model.state.offered).not.toContain("desk_approval_decide");
    expect(out.error).toMatch(/Unknown tool/);
    expect(h.desk.requests).toEqual([]);
    expect(h.desk.approvals.get(approvalId)?.status).toBe("pending");
  });
});
