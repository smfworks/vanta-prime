import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import {
  AGENT_HOP_LIMIT_EXCEEDED,
  AGENT_MESSAGE_DELIVERED,
  AGENT_MESSAGE_LOOP_DENIED,
  AGENT_MESSAGE_SENT,
  AGENT_MESSAGING_DENIED,
  AGENT_ORIGIN_SPOOF_DENIED,
  AGENT_RELAY_CAPABILITY_DENIED,
  AgentError,
  AgentMessageBus,
  AgentMessageStore,
  AgentProfileStore,
  evaluateAgentCapability,
  evaluateAgentRelayedCapability,
  stampAgentOrigin,
} from "../index.js";

let workspace: string;
let audit: AuditLog;
let profiles: AgentProfileStore;
let messages: AgentMessageStore;
let bus: AgentMessageBus;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-agents-msg-"));
  audit = new AuditLog(path.join(workspace, "vanta.db"));
  profiles = new AgentProfileStore({ workspaceRoot: workspace, audit });
  messages = new AgentMessageStore({ workspaceRoot: workspace, audit });
  bus = new AgentMessageBus({ profiles, messages, audit });
});

afterEach(() => {
  messages.close();
  profiles.close();
  audit.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

function createPair(options?: {
  senderSendTo?: string[];
  recipientReceiveFrom?: string[];
  senderHop?: number;
  recipientRelay?: Array<"filesystem.readWorkspace" | "filesystem.writeWorkspace" | "shell.localExec">;
  recipientCaps?: Record<string, { enabled: boolean; approval: "ask" | "allow" }>;
  senderCaps?: Record<string, { enabled: boolean; approval: "ask" | "allow" }>;
}) {
  const sender = profiles.create({
    id: "agent-a",
    name: "Agent A",
    description: "Sender.",
    systemPrompt: "send",
    capabilities: options?.senderCaps ?? {
      "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
      "shell.localExec": { enabled: true, approval: "allow" },
    },
    messaging: {
      allowSendTo: options?.senderSendTo ?? ["agent-b"],
      allowReceiveFrom: ["agent-b"],
      maxHopDepth: options?.senderHop,
      allowedRelayCapabilities: ["filesystem.writeWorkspace", "shell.localExec"],
    },
  });
  const recipient = profiles.create({
    id: "agent-b",
    name: "Agent B",
    description: "Recipient.",
    systemPrompt: "receive",
    capabilities: options?.recipientCaps ?? {
      "filesystem.readWorkspace": { enabled: true, approval: "ask" },
    },
    messaging: {
      allowSendTo: ["agent-a"],
      allowReceiveFrom: options?.recipientReceiveFrom ?? ["agent-a"],
      allowedRelayCapabilities: options?.recipientRelay ?? ["filesystem.readWorkspace"],
    },
  });
  return { sender, recipient };
}

function enableGlobal(
  keys: Array<"filesystem.readWorkspace" | "filesystem.writeWorkspace" | "shell.localExec">
) {
  let settings = loadDefaultSettings(workspace);
  const capabilities: Record<string, { enabled: boolean; approval: "allow" }> = {};
  for (const key of keys) {
    capabilities[key] = { enabled: true, approval: "allow" };
  }
  return applySettingsPatch(settings, { capabilities }, workspace);
}

describe("agent-to-agent messaging bus", () => {
  it("stores an authorized send with immutable agent origin and an audit receipt", () => {
    createPair();
    const sent = bus.send({
      fromAgentId: "agent-a",
      toAgentId: "agent-b",
      payload: { text: "status check" },
    });

    expect(sent.origin).toBe("agent:agent-a");
    expect(sent.fromAgentId).toBe("agent-a");
    expect(sent.toAgentId).toBe("agent-b");
    expect(sent.status).toBe("queued");
    expect(sent.hopDepth).toBe(1);
    expect(sent.payloadSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sent.correlationId.length).toBeGreaterThan(0);
    expect(messages.get(sent.id)?.origin).toBe("agent:agent-a");

    const receipt = audit.listAll().find((entry) => entry.code === AGENT_MESSAGE_SENT);
    expect(receipt).toBeDefined();
    expect(receipt?.reason).toContain("fromAgentId=agent-a");
    expect(receipt?.reason).toContain("toAgentId=agent-b");
    expect(receipt?.reason).toContain("origin=agent:agent-a");
    expect(receipt?.reason).toContain(`messageId=${sent.id}`);
    expect(receipt?.reason).toContain(`payloadSha256=${sent.payloadSha256}`);
    expect(receipt?.reason).toContain("hopDepth=1");
    expect(receipt?.evidenceSha256).toBe(sent.payloadSha256);
    expect(audit.verifyChain().ok).toBe(true);

    messages.close();
    messages = new AgentMessageStore({ workspaceRoot: workspace, audit });
    expect(messages.get(sent.id)?.payload).toEqual({ text: "status check" });
  });

  it("rejects caller-supplied origin spoofing", () => {
    createPair();
    for (const origin of ["user", "operator", "agent:other", "agent:agent-b"]) {
      try {
        bus.send({
          fromAgentId: "agent-a",
          toAgentId: "agent-b",
          payload: "spoof",
          origin,
        });
        throw new Error(`expected spoof ${origin} to fail`);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(AgentError);
        expect((err as AgentError).code).toBe(AGENT_ORIGIN_SPOOF_DENIED);
      }
    }
    expect(messages.list()).toEqual([]);
    expect(
      audit.listAll().some((entry) => entry.code === AGENT_ORIGIN_SPOOF_DENIED)
    ).toBe(true);
  });

  it("stamps origin from the sender id and ignores a matching caller origin", () => {
    createPair();
    expect(stampAgentOrigin("agent-a")).toBe("agent:agent-a");
    const sent = bus.send({
      fromAgentId: "agent-a",
      toAgentId: "agent-b",
      payload: "ok",
      origin: "agent:agent-a",
    });
    expect(sent.origin).toBe("agent:agent-a");
  });

  it("fails closed for unauthorized sender/recipient pairs and deny-by-default profiles", () => {
    createPair({ senderSendTo: ["agent-c"] });
    try {
      bus.send({
        fromAgentId: "agent-a",
        toAgentId: "agent-b",
        payload: "blocked",
      });
      throw new Error("expected unauthorized pair to fail");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).code).toBe(AGENT_MESSAGING_DENIED);
    }

    profiles.create({
      id: "plain",
      name: "Plain",
      description: "No messaging policy.",
      systemPrompt: "plain",
    });
    profiles.create({
      id: "peer",
      name: "Peer",
      description: "Also no messaging policy.",
      systemPrompt: "peer",
    });
    try {
      bus.send({
        fromAgentId: "plain",
        toAgentId: "peer",
        payload: "nope",
      });
      throw new Error("expected deny-by-default to fail");
    } catch (err: unknown) {
      expect((err as AgentError).code).toBe(AGENT_MESSAGING_DENIED);
    }
    expect(
      audit.listAll().some((entry) => entry.code === AGENT_MESSAGING_DENIED)
    ).toBe(true);
  });

  it("rejects hop-depth overflow and relay cycles", () => {
    profiles.create({
      id: "agent-a",
      name: "Agent A",
      description: "A",
      systemPrompt: "a",
      messaging: {
        allowSendTo: ["agent-b"],
        allowReceiveFrom: ["agent-b"],
        maxHopDepth: 2,
      },
    });
    profiles.create({
      id: "agent-b",
      name: "Agent B",
      description: "B",
      systemPrompt: "b",
      messaging: {
        allowSendTo: ["agent-c", "agent-a"],
        allowReceiveFrom: ["agent-a"],
        maxHopDepth: 2,
      },
    });
    profiles.create({
      id: "agent-c",
      name: "Agent C",
      description: "C",
      systemPrompt: "c",
      messaging: {
        allowSendTo: ["agent-d"],
        allowReceiveFrom: ["agent-b"],
        maxHopDepth: 2,
      },
    });
    profiles.create({
      id: "agent-d",
      name: "Agent D",
      description: "D",
      systemPrompt: "d",
      messaging: {
        allowSendTo: [],
        allowReceiveFrom: ["agent-c"],
        maxHopDepth: 2,
      },
    });

    const first = bus.send({
      fromAgentId: "agent-a",
      toAgentId: "agent-b",
      payload: "hop-1",
    });
    const second = bus.send({
      fromAgentId: "agent-b",
      toAgentId: "agent-c",
      payload: "hop-2",
      parentMessageId: first.id,
    });
    expect(second.hopDepth).toBe(2);
    expect(second.correlationId).toBe(first.correlationId);

    try {
      bus.send({
        fromAgentId: "agent-c",
        toAgentId: "agent-d",
        payload: "hop-3",
        parentMessageId: second.id,
      });
      throw new Error("expected hop overflow to fail");
    } catch (err: unknown) {
      expect((err as AgentError).code).toBe(AGENT_HOP_LIMIT_EXCEEDED);
    }

    const loopStart = bus.send({
      fromAgentId: "agent-a",
      toAgentId: "agent-b",
      payload: "loop-start",
    });
    try {
      bus.send({
        fromAgentId: "agent-b",
        toAgentId: "agent-a",
        payload: "loop-back",
        parentMessageId: loopStart.id,
      });
      throw new Error("expected direct loop to fail");
    } catch (err: unknown) {
      expect((err as AgentError).code).toBe(AGENT_MESSAGE_LOOP_DENIED);
    }

    expect(
      audit.listAll().some((entry) => entry.code === AGENT_HOP_LIMIT_EXCEEDED)
    ).toBe(true);
    expect(
      audit.listAll().some((entry) => entry.code === AGENT_MESSAGE_LOOP_DENIED)
    ).toBe(true);
  });

  it("acks a queued message as delivered and records the receipt", () => {
    createPair();
    const sent = bus.send({
      fromAgentId: "agent-a",
      toAgentId: "agent-b",
      payload: "please ack",
    });
    const acked = bus.ack(sent.id, { agentId: "agent-b" });
    expect(acked.status).toBe("delivered");
    expect(acked.deliveredAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(
      audit.listAll().some((entry) => entry.code === AGENT_MESSAGE_DELIVERED)
    ).toBe(true);
  });
});

describe("relayed capability intersection", () => {
  it("never lets a relay inherit the sender grant or escalate the target", () => {
    const { recipient } = createPair({
      recipientCaps: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
      recipientRelay: ["filesystem.readWorkspace"],
    });
    const settings = enableGlobal([
      "filesystem.readWorkspace",
      "filesystem.writeWorkspace",
      "shell.localExec",
    ]);

    const inherited = evaluateAgentRelayedCapability(
      settings,
      recipient,
      "agent:agent-a",
      "filesystem.writeWorkspace",
      { path: "notes.txt" },
      { audit, sessionId: "relay" }
    );
    expect(inherited.allowed).toBe(false);
    expect(inherited.code).toBe(AGENT_RELAY_CAPABILITY_DENIED);

    const viaEvaluate = evaluateAgentCapability(
      settings,
      recipient,
      "shell.localExec",
      { command: "id" },
      { audit, sessionId: "relay", origin: "agent:agent-a" }
    );
    expect(viaEvaluate.allowed).toBe(false);
    expect(viaEvaluate.code).toBe(AGENT_RELAY_CAPABILITY_DENIED);
    expect(
      audit.listAll().some((entry) => entry.code === AGENT_RELAY_CAPABILITY_DENIED)
    ).toBe(true);
  });

  it("cannot auto-approve ask capabilities or use grants outside allowedRelayCapabilities", () => {
    const { recipient } = createPair({
      recipientCaps: {
        "filesystem.readWorkspace": { enabled: true, approval: "ask" },
        "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
      },
      recipientRelay: ["filesystem.readWorkspace"],
    });
    const settings = enableGlobal([
      "filesystem.readWorkspace",
      "filesystem.writeWorkspace",
    ]);

    const ask = evaluateAgentRelayedCapability(
      settings,
      recipient,
      "agent:agent-a",
      "filesystem.readWorkspace",
      { path: "notes.txt" },
      { audit, sessionId: "relay" }
    );
    expect(ask.allowed).toBe(true);
    expect(ask.mode).toBe("ask");

    const outside = evaluateAgentRelayedCapability(
      settings,
      recipient,
      "agent:agent-a",
      "filesystem.writeWorkspace",
      { path: "notes.txt", content: "nope" },
      { audit, sessionId: "relay" }
    );
    expect(outside.allowed).toBe(false);
    expect(outside.code).toBe(AGENT_RELAY_CAPABILITY_DENIED);
  });
});
