import { attachment } from "./botAttachments.js";
import { chatParts, interruptible } from "./botChat.js";
import { botContext } from "./botContext.js";
import { branchPrefix, searchTurns, exportTranscript } from "@vanta-prime/memory";
import { retirement } from "./botOperations.js";
import { importBot } from "./botImport.js";
import { uploadAvatar } from "./botAssets.js";
import {
  discoverWorkflowFiles,
  readWorkflowFile,
  validateWorkflowYaml,
} from "@vanta-prime/workflows";
import {
  skillConfiguration,
  exportBundle,
  serializeBundle,
  normalizeAgentCapabilities,
} from "@vanta-prime/agents";
import { randomUUID } from "node:crypto";
import { LocalBackend } from "@vanta-prime/backends";
import path from "node:path";
import {
  assertAgentWorkspacePath,
  assertDirectPath,
  canonicalizeExisting,
  BotError,
  evaluateAgentCapability,
  type BotProfile,
  type AgentProfileStore,
  type BotWorkflowBinding,
} from "@vanta-prime/agents";
import { ScopedMemory, type MemoryEmbedder } from "@vanta-prime/memory";
import { CAPABILITY_KEYS, type CapabilityKey, type PolicyEngine } from "@vanta-prime/policy";
import { SkillRegistry, skillPermitted } from "@vanta-prime/skills";
import {
  AgentRuntime,
  registerSkillTools,
  botModelRouting,
  type LlmProvider,
  type RuntimeConfig,
} from "@vanta-prime/runtime";
import { WorkflowRunner, WorkflowStore, type WorkflowRunnerOptions } from "@vanta-prime/workflows";
import { contextForProfile, peerWorkspaceRoots } from "./agentTurn.js";
import { registerBotFileTools, registerMemoryTool } from "./tools.js";
import { resolveBotScope, requiredString, mismatch } from "./botScope.js";
import { BotSummary, page } from "./botSummary.js";
import { BotRuns } from "./botRuns.js";
import { BotAutomations } from "./botAutomations.js";

type Params = Record<string, unknown>;
interface Services {
  pendingApprovals?: (id: string) => string[];
  store: AgentProfileStore;
  policy: PolicyEngine;
  runtime: AgentRuntime;
  skills: SkillRegistry;
  embedder: MemoryEmbedder;
  integrity: () => void;
  registry: RuntimeConfig["registry"];
  verifier: RuntimeConfig["verifier"];
  route?: (
    profile: BotProfile,
    selection: (provider: string, model: string) => void
  ) => LlmProvider;
  workflow: () => WorkflowRunnerOptions;
}
export class BotResources {
  private memories = new Map<string, ScopedMemory>();
  private workflows = new Map<string, WorkflowRunner>();
  private fileBackends = new Map<string, LocalBackend>();
  readonly listeners = new Set<(id: string | null) => void>();
  stopActive(botId: string) {
    this.runs.stop(botId);
  }
  notify(id: string) {
    for (const callback of this.listeners) callback(id);
  }
  private runs = new BotRuns((id, event) => {
    if (event) this.summary.record(id, event);
    this.notify(id);
  });
  readonly summary: BotSummary;
  private automation: BotAutomations;
  constructor(private services: Services) {
    this.summary = new BotSummary(services.store, this.runs);
    this.automation = new BotAutomations(services.store, async (job, ancestry) => {
      const { action, botId } = job;
      if (action.kind === "workflow") {
        await this.workflow(botId, action.workflowId, action.inputs, ancestry);
        return;
      }
      const session = this.memory(botId).ownership.create(job.name);
      const run = this.send(
        botId,
        session.sessionId,
        { prompt: action.prompt, clientMessageId: randomUUID() },
        ancestry
      );
      await run.done;
      if (run.status !== "completed") throw new Error("Prompt failed");
    });
  }
  private root() {
    return path.join(this.services.store.workspaceRoot, ".bot-data");
  }
  private ownerRoot(botId: string) {
    return path.join(this.root(), this.services.store.bindings.namespace(botId));
  }
  private memory(botId: string) {
    const root = this.ownerRoot(botId);
    let memory = this.memories.get(root);
    if (!memory) {
      assertDirectPath(this.services.store.workspaceRoot, path.join(this.ownerRoot(botId), botId));
      memory = new ScopedMemory(root, botId, this.services.policy, this.services.embedder);
      this.memories.set(root, memory);
    }
    return memory;
  }
  private async fileBackend(botId: string, workspaceRoot: string) {
    // Refuse a workspace that was swapped for a link since provisioning.
    assertDirectPath(canonicalizeExisting(this.services.store.workspaceRoot), workspaceRoot);
    const key = JSON.stringify([this.ownerRoot(botId), botId, workspaceRoot]);
    let backend = this.fileBackends.get(key);
    if (!backend) {
      backend = new LocalBackend();
      await backend.init(workspaceRoot);
      this.fileBackends.set(key, backend);
    }
    return backend;
  }
  private runner(botId: string) {
    let runner = this.workflows.get(this.ownerRoot(botId));
    if (!runner) {
      this.memory(botId);
      runner = new WorkflowRunner({
        ...this.services.workflow(),
        store: new WorkflowStore(path.join(this.ownerRoot(botId), botId)),
      });
      this.workflows.set(this.ownerRoot(botId), runner);
    }
    return runner;
  }
  private allowed(botId: string, key: string) {
    const { store, policy } = this.services;
    return (
      CAPABILITY_KEYS.includes(key as CapabilityKey) &&
      evaluateAgentCapability(
        policy.getSettings(),
        resolveBotScope(store, botId),
        key as CapabilityKey,
        {}
      ).mode === "allow"
    );
  }
  private async workflow(botId: string, id: string, inputs: Params, ancestry: string[]) {
    const { store, integrity } = this.services;
    integrity();
    const agent = resolveBotScope(store, botId);
    const binding = () =>
      store.bindings
        .list<BotWorkflowBinding>(botId, "workflow")
        .find((b) => b.workflowId === id && b.enabled);
    const row = binding();
    if (!row) return mismatch();
    assertAgentWorkspacePath(store.require("primary"), id, {
      peerWorkspaceRoots: peerWorkspaceRoots(store, "primary"),
    });
    const checkActive = () => {
      integrity();
      if (
        resolveBotScope(store, botId).workspaceRoot !== agent.workspaceRoot ||
        binding()?.revision !== row.revision
      )
        return mismatch();
    };
    const checkPath = (target: string) => {
      checkActive();
      assertAgentWorkspacePath(resolveBotScope(store, botId), target, {
        peerWorkspaceRoots: peerWorkspaceRoots(store, botId),
      });
    };
    const runner = this.runner(botId);
    let record: Awaited<ReturnType<typeof runner.run>> | undefined;
    let failure: unknown;
    const tracking = this.runs.start(
      botId,
      randomUUID(),
      randomUUID(),
      async (_, signal) => {
        try {
          record = await runner.run({
            path: id,
            inputs: { ...row.defaultInputs, ...inputs },
            agentId: botId,
            scope: {
              botId,
              workflowId: id,
              root: agent.workspaceRoot,
              bindingRevision: row.revision,
              checkActive: () => {
                signal.throwIfAborted();
                checkActive();
              },
              checkPath,
              authorize: (key) => {
                if (!this.allowed(botId, key)) throw new Error("Workflow permission denied");
              },
            },
          });
        } catch (error) {
          failure = error;
          throw error;
        }
        if (record.state !== "completed") throw new Error("Workflow did not complete");
      },
      "workflow"
    );
    await tracking.done;
    if (!record) throw failure ?? new Error(tracking.reason ?? "Workflow unavailable");
    this.automation.event(botId, "workflow.completed", record.runId, { workflowId: id }, ancestry);
    return record;
  }
  private send(botId: string, sessionId: string, p: Params, ancestry: string[] = []) {
    const { store, policy, runtime, skills, integrity, registry, verifier } = this.services;
    resolveBotScope(store, botId);
    const memory = this.memory(botId);
    memory.ownership.require(sessionId);
    const prompt = requiredString(p.prompt);
    if (p.modelOverride !== undefined) {
      const target = p.modelOverride as Params;
      const configured = store.require(botId).model;
      if (
        !configured?.providerId ||
        !configured.modelId ||
        target?.providerId !== configured.providerId ||
        target.modelId !== configured.modelId
      )
        throw new BotError("BOT_POLICY_DENIED", "Use the configured model.");
    }
    const parts = chatParts(memory.ownership, sessionId, prompt, p.attachments ?? []);
    return this.runs.start(
      botId,
      sessionId,
      requiredString(p.clientMessageId),
      async (events, signal) => {
        integrity();
        const profile = resolveBotScope(store, botId);
        const agentContext = {
          ...contextForProfile({
            store,
            profile,
            backendWorkspaceRoot: profile.workspaceRoot,
          }),
          botId,
          isolate: true,
          unrestrictedSkills: false,
        };
        const snapshot = store.bots.get(botId);
        const checkCurrent = () => {
          integrity();
          resolveBotScope(store, botId);
          if (store.bots.metadata(botId).revision !== snapshot.metadata.revision)
            throw new BotError("BOT_REVISION_CONFLICT", "Profile changed during execution.");
          signal.throwIfAborted();
        };
        const { temperature, contextLimit } = snapshot.metadata.modelSettings;
        agentContext.profile = {
          ...profile,
          systemPrompt: [
            profile.systemPrompt,
            snapshot.metadata.persona.responseStyle,
            ...snapshot.metadata.persona.guardrails,
            ...store.bindings
              .skills(botId)
              .filter((s) => s.enabled)
              .map((s) => s.configuration.instructions),
          ]
            .filter(Boolean)
            .join("\n"),
        };
        let usedModel: string | undefined;
        const selected =
          this.services.route?.(snapshot, (providerId, model) => {
            usedModel = model;
            events.emit("chat.model", { providerId, model });
          }) ?? runtime.getProvider();
        const provider: LlmProvider = {
          id: selected.id,
          complete: (req) => {
            checkCurrent();
            return interruptible(
              signal,
              selected.complete({ ...req, temperature: temperature ?? req.temperature })
            );
          },
        };
        const model = botModelRouting(agentContext, botId, runtime.getModel(), provider.id);
        const local = new SkillRegistry(path.join(this.ownerRoot(botId), botId), policy);
        try {
          await local.reloadIndex();
          checkCurrent();
          const scoped = (source: "shared" | "local") =>
            (source === "shared" ? skills : local).scoped(
              (skill) =>
                store.bindings
                  .skills(botId)
                  .some((b) => b.enabled && b.skillId === skill.name && b.source === source) &&
                skillPermitted(skill, botId, (k) => this.allowed(botId, k))
            );
          const select = (name: string) =>
            scoped(
              store.bindings.skills(botId).find((b) => b.skillId === name)?.source ?? "shared"
            );
          const effective = {
            listSummaries: () => [
              ...scoped("shared").listSummaries(),
              ...scoped("local").listSummaries(),
            ],
            loadSkill: (name: string) => select(name).loadSkill(name),
            readSkillResource: (name: string, file: string) =>
              select(name).readSkillResource(name, file),
          };
          const settings = policy.getSettings();
          const turn = new AgentRuntime({
            workspaceRoot: profile.workspaceRoot,
            policy,
            registry,
            verifier,
            historyBudget: contextLimit ? { maxChars: contextLimit } : undefined,
            skills: effective,
            memory,
            model,
            provider,
            integrityGuard: { assertReady: checkCurrent },
          });
          registerSkillTools(turn, {
            skills: effective,
            policy,
            isRegulatoryMode: () => settings.regulatory.enabled,
          });
          const backend = await this.fileBackend(botId, profile.workspaceRoot);
          checkCurrent();
          registerBotFileTools(turn, runtime, {
            botId,
            workspaceRoot: profile.workspaceRoot,
            backend,
            services: {
              verifier,
              policy,
              isRegulatoryMode: () => policy.getSettings().regulatory.enabled,
            },
          });
          registerMemoryTool(turn, {
            memory,
            isRegulatoryMode: () => policy.getSettings().regulatory.enabled,
          });
          const trace: string[] = [];
          const step = (label: string) => {
            if (trace.length < 100)
              trace.push(new Date().toISOString() + " · " + label.slice(0, 128));
          };
          const result = await turn.runTurn({
            chatRun: {
              runId: events.identity.runId,
              routine: ancestry.length > 0,
              trace,
              approval: (toolName, approved) => {
                const summary =
                  toolName + (approved ? " approved" : " approval required or denied");
                step(summary);
                events.emit("chat.approval", { summary });
              },
              partial: () => events.snapshot(),
            },
            botId,
            agentContext,
            sessionId,
            ...parts,
            signal,
            settings,
            onTextDelta: (delta) => {
              if (!signal.aborted) events.emit("chat.delta", { delta });
            },
            onVerificationEvent: (event) => {
              const summary = event.toolName + " verification " + event.status;
              step(summary);
              events.emit("chat.reasoning", { summary });
            },
            turnHooks: {
              onToolCall: (call) => {
                step(
                  call.name +
                    " started · " +
                    Object.keys(call.arguments ?? {}).length +
                    " arguments"
                );
                events.emit("chat.toolStarted", { name: call.name, id: call.id });
              },
              beforeToolExecute: ({ call }) => {
                checkCurrent();
                events.emit("chat.toolUpdated", { id: call.id });
              },
              afterToolExecute: ({ call, error }) => {
                step(call.name + (error ? " failed" : " completed"));
                events.emit("chat.toolCompleted", { id: call.id, failed: !!error });
              },
            },
          });
          signal.throwIfAborted();
          if (result.stopReason === "provider_error") throw new Error("Provider failed");
          if (result.usage) events.emit("chat.usage", result.usage);
          const artifact = memory.ownership.output(
            sessionId,
            events.identity.runId,
            result.output,
            result.usage
          );
          events.emit("chat.artifact", artifact);
          this.automation.event(
            botId,
            "artifact.created",
            artifact.assetId,
            { sessionId },
            ancestry
          );
          return {
            usage: result.usage,
            output: result.output,
            model: usedModel ?? model,
            artifact,
          };
        } finally {
          local.close();
        }
      }
    );
  }
  async handle(method: string, p: Params) {
    const { store, skills } = this.services;
    if (method === "fleet.summary") return this.summary.fleet(p);
    const catalog = () => skills.listSummaries().map((s) => s.name);
    const definitions = () =>
      discoverWorkflowFiles(store.workspaceRoot).flatMap((file) => {
        const id = path.relative(store.workspaceRoot, file).split(path.sep).join("/");

        try {
          assertAgentWorkspacePath(store.require("primary"), id, {
            peerWorkspaceRoots: peerWorkspaceRoots(store, "primary"),
          });
          const source = readWorkflowFile(store.workspaceRoot, id);
          if (!source.ok) return [];
          const validated = validateWorkflowYaml(source.source);
          return validated.ok ? [{ id, inputs: validated.workflow.inputs }] : [];
        } catch {
          return [];
        }
      });
    if (["studio.provision", "studio.apply", "studio.preview", "studio.clone"].includes(method)) {
      const result = importBot(
        store,
        this.services.policy,
        catalog(),
        definitions().map((w) => w.id),
        method,
        p
      );
      if (method !== "studio.preview") this.notify("");
      return result;
    }
    const botId = requiredString(p.botId);
    if (method !== "studio.delete") store.bots.get(botId);
    if (p.agentId !== undefined && p.agentId !== botId) return mismatch();
    if (method === "studio.export") {
      try {
        return { bundle: serializeBundle(exportBundle(store, botId), p.format === "yaml") };
      } catch {
        throw new BotError(
          "BOT_INVALID",
          "Export blocked. Check for nonportable paths, credentials or unsupported configuration."
        );
      }
    }
    if (method === "studio.impact" || method === "studio.delete") {
      const pendingApprovals = this.services.pendingApprovals?.(botId) ?? [];
      if (method === "studio.delete" && pendingApprovals.length)
        throw new BotError("BOT_DELETE_CONFLICT", "Resolve pending approvals first.");
      const result = retirement(store, this.runs, botId, p, method === "studio.delete");
      if (method === "studio.delete") this.notify("");
      return { ...result, pendingApprovals };
    }
    if (method === "studio.avatar") {
      const result = uploadAvatar(store, botId, p.pixels, p.expectedRevision);
      this.notify(botId);
      return result;
    }
    if (method === "studio.image") {
      const avatar = store.bots.metadata(botId).identity.avatar;
      return avatar.kind === "image" ? (store.bindings.list(botId, "avatar")[0] ?? {}) : {};
    }
    if (method === "studio.policy") {
      const settings = this.services.policy.getSettings();
      const agent = store.require(botId);
      if (p.capabilities) agent.capabilities = normalizeAgentCapabilities(p.capabilities);
      return {
        providers: settings.providers.entries.map(({ id, model }) => ({ id, model })),
        modes: Object.fromEntries(
          CAPABILITY_KEYS.map((k) => [k, evaluateAgentCapability(settings, agent, k, {}).mode])
        ),
      };
    }
    if (method === "botActivity.list") return page(this.summary.activity(botId), p.offset, p.limit);
    if (method === "botActivity.read") {
      let sessionId: string | undefined;
      if (p.sessionId !== undefined) {
        try {
          sessionId = this.memory(botId).ownership.require(requiredString(p.sessionId)).sessionId;
        } catch {
          return mismatch();
        }
      }
      const view = this.summary.read(botId, sessionId);
      this.notify(botId);
      return view;
    }
    const mutation = /\.(create|update|delete|attach|detach|bind|unbind|remove|branch)$/.test(
      method
    );
    if (mutation && store.bots.metadata(botId).status === "archived")
      throw new BotError("BOT_ARCHIVED", "Restore before editing.");
    if (method.startsWith("automations.")) {
      const result = await this.automation.handle(method, botId, p);
      if (mutation) this.notify(botId);
      return result;
    }
    const memory = this.memory(botId);
    const sessions = memory.ownership;
    const session = () => {
      try {
        return sessions.require(requiredString(p.sessionId));
      } catch {
        return mismatch();
      }
    };
    if (method.startsWith("botSkills.")) {
      if (method === "botSkills.list")
        return { bindings: store.bindings.skills(botId), catalog: catalog() };
      const id = requiredString(p.skillId);
      const source =
        p.source ?? store.bindings.skills(botId).find((b) => b.skillId === id)?.source ?? "shared";
      if (source !== "shared" && source !== "local") return mismatch();
      if (method !== "botSkills.detach") {
        const local =
          source === "local"
            ? new SkillRegistry(path.join(this.ownerRoot(botId), botId), this.services.policy)
            : undefined;
        try {
          await local?.reloadIndex();
          if (!(local ?? skills).listSummaries().some((s) => s.name === id)) return mismatch();
        } finally {
          local?.close();
        }
      }
      const configuration = skillConfiguration.optional().parse(p.configuration);
      const attached = store.bindings.skills(botId).some((b) => b.skillId === id);
      if (attached === (method === "botSkills.attach"))
        throw new BotError("BOT_REVISION_CONFLICT", "Skill membership changed.");
      if (p.enabled !== undefined && typeof p.enabled !== "boolean")
        throw new Error("Invalid enabled");
      const result = store.bindings.bind(
        botId,
        "skill",
        id,
        { ...p, source, configuration },
        method === "botSkills.detach"
      );
      this.notify(botId);
      return result;
    }
    if (method.startsWith("botWorkflows.")) {
      const runner = this.runner(botId);
      if (method === "botWorkflows.list") {
        const available = definitions();
        return {
          bindings: store.bindings.list(botId, "workflow"),
          catalog: available.map((w) => w.id),
          inputs: Object.fromEntries(available.map((w) => [w.id, w.inputs])),
        };
      }
      if (method === "botWorkflows.runs") return { runs: runner.listRuns() };
      if (method === "botWorkflows.status" || method === "botWorkflows.cancel") {
        const id = requiredString(p.runId);
        try {
          if (runner.status(id).botId !== botId) return mismatch();
        } catch {
          return mismatch();
        }
        return method === "botWorkflows.cancel" ? runner.cancel(id) : runner.status(id);
      }
      const id = requiredString(p.workflowId);
      if (method === "botWorkflows.run")
        return this.workflow(botId, id, (p.inputs ?? {}) as Params, []);
      const bound = store.bindings
        .list<BotWorkflowBinding>(botId, "workflow")
        .some((b) => b.workflowId === id);
      if (bound === (method === "botWorkflows.bind"))
        throw new BotError("BOT_REVISION_CONFLICT", "Workflow membership changed.");
      if (
        p.defaultInputs !== undefined &&
        (!p.defaultInputs || typeof p.defaultInputs !== "object" || Array.isArray(p.defaultInputs))
      )
        throw new BotError("BOT_INVALID", "Expected workflow inputs.");
      if (method !== "botWorkflows.unbind") {
        assertAgentWorkspacePath(store.require("primary"), id, {
          peerWorkspaceRoots: peerWorkspaceRoots(store, "primary"),
        });
        const file = readWorkflowFile(store.workspaceRoot, id);
        if (
          !file.ok ||
          !validateWorkflowYaml(file.source, {
            inputs: p.defaultInputs as Params | undefined,
            requireInputs: false,
          }).ok
        )
          return mismatch();
      }
      if (p.enabled !== undefined && typeof p.enabled !== "boolean")
        throw new Error("Invalid enabled");
      const result = store.bindings.bind(
        botId,
        "workflow",
        id,
        p,
        method === "botWorkflows.unbind"
      );
      this.notify(botId);
      return result;
    }
    switch (method) {
      case "botSessions.branch": {
        resolveBotScope(store, botId);
        const parent = session();
        const turns = await memory.readTranscript(parent.sessionId);
        const prefix = branchPrefix(turns, p.beforeIndex);
        const branch = sessions.create(parent.title, parent.sessionId);
        for (const turn of prefix)
          await memory.appendTurn({ ...turn, runId: undefined, sessionId: branch.sessionId });
        return branch;
      }
      case "botSessions.create":
        resolveBotScope(store, botId);
        return sessions.create(typeof p.title === "string" ? p.title : "");
      case "botSessions.list":
        return { sessions: sessions.list() };
      case "botSessions.get":
      case "botSessions.export": {
        const record = session();
        const turns = await memory.readTranscript(record.sessionId);
        if (method === "botSessions.export" && p.format)
          return { content: exportTranscript(turns, p.format) };
        const outputs = sessions.outputs(record.sessionId);
        return {
          ...record,
          turns: turns.map((t) =>
            t.runId && t.role === "assistant" ? { ...t, ...outputs.get(t.runId) } : t
          ),
          context: botContext(turns, store.bots.metadata(botId).modelSettings.contextLimit),
        };
      }
      case "botSessions.update": {
        const s = session();
        return sessions.update(
          s.sessionId,
          typeof p.title === "string" ? p.title : s.title,
          typeof p.pinned === "boolean" ? p.pinned : s.pinned,
          typeof p.archived === "boolean" ? p.archived : s.archived
        );
      }
      case "botSessions.search":
        if (p.transcript === true) {
          const query = requiredString(p.query);
          const hits = [];
          for (const row of p.sessionId ? [session()] : sessions.list()) {
            const matches = searchTurns(await memory.readTranscript(row.sessionId), query);
            for (const match of matches) hits.push({ ...match, sessionId: row.sessionId });
            if (hits.length >= 100) break;
          }
          return { hits: hits.slice(0, 100) };
        }
      case "botContext.search":
        return { hits: await memory.searchSessionsHybrid(requiredString(p.query)) };
      case "studio.note": {
        resolveBotScope(store, botId);
        if (!this.allowed(botId, "memory.autoPersist"))
          throw new BotError("BOT_POLICY_DENIED", "Memory writes require permission.");
        return memory.writeMemoryNote({
          agentId: botId,
          sessionId: session().sessionId,
          target: "curated",
          heading: "Studio",
          content: requiredString(p.content),
          regulatoryMode: this.services.policy.getSettings().regulatory.enabled,
        });
      }
      case "botContext.summary":
        return {
          botId,
          memory: await memory.readMemory(),
          sessions: sessions.list().length,
        };
      case "botContext.attach":
        attachment(requiredString(p.content), p.name);
        return sessions.attach(session().sessionId, "attachment", requiredString(p.content));
      case "botAssets.get":
      case "botAssets.remove":
        try {
          return sessions.asset(requiredString(p.assetId), method === "botAssets.remove");
        } catch {
          return mismatch();
        }
      case "botChat.send":
        return this.send(botId, session().sessionId, p).events.identity;
      case "botChat.status":
      case "botChat.reconcile":
      case "botChat.cancel":
        return this.runs.read(
          botId,
          session().sessionId,
          requiredString(p.runId),
          method === "botChat.cancel",
          Number(p.afterSequence ?? 0)
        );
      default:
        throw new Error("Unsupported method");
    }
  }
  async close() {
    for (const listener of this.listeners) listener(null);
    this.automation.close();
    await this.runs.close();
    for (const runner of this.workflows.values()) runner.close();
    for (const memory of this.memories.values()) memory.close();
    for (const backend of this.fileBackends.values()) await backend.teardown();
    this.fileBackends.clear();
  }
}
