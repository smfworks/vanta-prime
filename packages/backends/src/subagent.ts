import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ConnectConfig } from "ssh2";
import {
  CAPABILITY_KEYS,
  PolicyEngine,
  applySettingsPatch,
  effectiveMode,
  loadDefaultSettings,
  type CapabilityKey,
  type PolicyEngine as PolicyEngineType,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  DockerBackend,
  DockerBackendError,
  LocalBackend,
  SshBackend,
  type DockerBackendOptions,
  type SshBackendOptions,
} from "./implementations.js";
import type {
  BackendKind,
  ExecResult,
  ExecutionBackend,
} from "./types.js";

export interface ApprovalRequest {
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  riskLevel: "medium" | "high";
}

export type ApprovalResolver = (req: ApprovalRequest) => Promise<boolean>;

export type SubagentRole = "worker" | "defender";
export type SubagentStatus = "running" | "completed" | "killed" | "failed";

export type CapabilityRequest =
  | Partial<Record<CapabilityKey, boolean>>
  | readonly CapabilityKey[];

export interface SubagentBudget {
  maxTurns: number;
  maxTokens: number;
  timeoutMs: number;
}

export interface DefenderFinding {
  severity: "low" | "medium" | "high" | "critical";
  title: string;
  detail: string;
  path?: string;
}

export interface DefenderReport {
  summary: string;
  findings: DefenderFinding[];
}

export interface SubagentPublicRecord {
  id: string;
  role: SubagentRole;
  status: SubagentStatus;
  backend: BackendKind;
  capabilities: CapabilityKey[];
  createdAt: string;
  killedAt?: string;
  terminationVerified?: boolean;
  task: string;
}

export interface SubagentRun {
  runId: string;
  parentSessionId: string;
  workspacePath: string;
  backend: ExecutionBackend;
  createdAt: string;
  task: string;
  role: SubagentRole;
  status: SubagentStatus;
  /** Capabilities the parent had enabled at spawn time (no escalation later). */
  allowedCapabilities: CapabilityKey[];
  capabilitySnapshot: Record<CapabilityKey, boolean>;
  abortController: AbortController;
  budget: SubagentBudget;
  policy: PolicyEngineType;
  killedAt?: string;
  terminationVerified?: boolean;
  report?: DefenderReport;
}

export interface SubagentRunnerContext {
  run: SubagentRun;
  signal: AbortSignal;
  policy: PolicyEngineType;
  budget: SubagentBudget;
}

export type SubagentRunner = (
  ctx: SubagentRunnerContext
) => Promise<DefenderReport>;

export interface SubagentLifecycleEvent {
  type: "spawned" | "completed" | "killed";
  record: SubagentPublicRecord;
  report?: DefenderReport;
}

export interface SubagentManagerOptions {
  docker?: DockerBackendOptions;
  sshConfigs?: Record<string, ConnectConfig>;
  /** Test seam for the SSH transport. */
  sshBackendOptions?: SshBackendOptions;
  runner?: SubagentRunner;
  onLifecycle?: (event: SubagentLifecycleEvent) => void;
  defaultBudget?: Partial<SubagentBudget>;
}

const DEFENDER_BUDGET: SubagentBudget = {
  maxTurns: 4,
  maxTokens: 1024,
  timeoutMs: 30_000,
};

const WORKER_BUDGET: SubagentBudget = {
  maxTurns: 8,
  maxTokens: 2048,
  timeoutMs: 60_000,
};

const DEFENDER_ALLOWED: ReadonlySet<CapabilityKey> = new Set([
  "filesystem.readWorkspace",
]);

function emptySnapshot(): Record<CapabilityKey, boolean> {
  return Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])) as Record<
    CapabilityKey,
    boolean
  >;
}

function snapshotFromKeys(keys: readonly CapabilityKey[]): Record<CapabilityKey, boolean> {
  const snapshot = emptySnapshot();
  for (const key of keys) snapshot[key] = true;
  return snapshot;
}

function keysFromSnapshot(snapshot: Record<CapabilityKey, boolean>): CapabilityKey[] {
  return CAPABILITY_KEYS.filter((key) => snapshot[key]);
}

function requestedKeys(request: CapabilityRequest | undefined): CapabilityKey[] | undefined {
  if (!request) return undefined;
  if (Array.isArray(request)) {
    return request.filter((key): key is CapabilityKey =>
      (CAPABILITY_KEYS as readonly string[]).includes(key)
    );
  }
  return CAPABILITY_KEYS.filter(
    (key) => (request as Partial<Record<CapabilityKey, boolean>>)[key] === true
  );
}

export function intersectCapabilities(
  parent: readonly CapabilityKey[],
  requested: CapabilityRequest | undefined,
  role: SubagentRole
): CapabilityKey[] {
  const parentSet = new Set(parent);
  const asked = requestedKeys(requested);
  const baseline =
    role === "defender"
      ? CAPABILITY_KEYS.filter((key) => DEFENDER_ALLOWED.has(key))
      : asked ?? [...parent];
  return baseline.filter((key) => parentSet.has(key));
}

export function hashCapabilityEvidence(payload: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function narrowedSettings(
  parent: VantaSecuritySettings,
  childKeys: readonly CapabilityKey[],
  workspaceRoot: string
): VantaSecuritySettings {
  const capabilities: Partial<
    Record<CapabilityKey, { enabled: boolean; approval: "allow" }>
  > = {};
  const allowed = new Set(childKeys);
  for (const key of CAPABILITY_KEYS) {
    capabilities[key] = {
      enabled: allowed.has(key),
      approval: "allow",
    };
  }
  return applySettingsPatch(
    { ...loadDefaultSettings(workspaceRoot), regulatory: parent.regulatory, network: parent.network },
    { capabilities, blockedPathPatterns: parent.blockedPathPatterns },
    workspaceRoot
  );
}

export class SubagentManager {
  private active = new Map<string, SubagentRun>();
  private records = new Map<string, SubagentRun>();
  private completions = new Map<string, Promise<DefenderReport | undefined>>();

  constructor(
    private readonly rootWorkspace: string,
    private readonly policy: PolicyEngineType,
    private readonly options: SubagentManagerOptions = {}
  ) {}

  listActive(): SubagentRun[] {
    return [...this.active.values()];
  }

  list(): SubagentPublicRecord[] {
    return [...this.records.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((run) => this.toPublic(run));
  }

  get(runId: string): SubagentRun | undefined {
    return this.records.get(runId);
  }

  toPublic(run: SubagentRun): SubagentPublicRecord {
    return {
      id: run.runId,
      role: run.role,
      status: run.status,
      backend: run.backend.kind,
      capabilities: keysFromSnapshot(run.capabilitySnapshot),
      createdAt: run.createdAt,
      killedAt: run.killedAt,
      terminationVerified: run.terminationVerified,
      task: run.task,
    };
  }

  private enabledCapabilities(): CapabilityKey[] {
    const settings = this.policy.getSettings();
    return CAPABILITY_KEYS.filter((key) => effectiveMode(settings, key) !== "deny");
  }

  private emit(event: SubagentLifecycleEvent): void {
    this.options.onLifecycle?.(event);
  }

  private async gate(
    ctx: {
      agentId: string;
      sessionId: string;
      toolName: string;
      requiredCapability: CapabilityKey;
      args: Record<string, unknown>;
      backend: BackendKind;
      regulatoryMode: boolean;
    },
    approval?: ApprovalResolver
  ): Promise<{ allowed: boolean; reason?: string }> {
    const verdict = await this.policy.evaluate(ctx);
    if (verdict.action === "block") {
      return {
        allowed: false,
        reason: verdict.blockedBy?.reason ?? "Blocked by policy",
      };
    }
    if (verdict.action === "require_approval") {
      if (!approval || !verdict.approval) {
        return {
          allowed: false,
          reason: verdict.approval?.summary ?? "Operator approval required",
        };
      }
      const approved = await approval({
        toolName: ctx.toolName,
        args: ctx.args,
        summary: verdict.approval.summary,
        riskLevel: verdict.approval.riskLevel,
      });
      return approved
        ? { allowed: true }
        : { allowed: false, reason: "Approval denied by operator" };
    }
    return { allowed: true };
  }

  async spawn(params: {
    agentId: string;
    sessionId: string;
    task: string;
    backendKind?: BackendKind;
    regulatoryMode: boolean;
    approval?: ApprovalResolver;
    sshConfig?: ConnectConfig;
    /** Runtime already evaluated subagent_spawn and any operator approval. */
    skipSpawnGate?: boolean;
    role?: SubagentRole;
    capabilities?: CapabilityRequest;
    budget?: Partial<SubagentBudget>;
    /** When false, defender analysis starts in the background. Default true. */
    wait?: boolean;
  }): Promise<{
    spawned: boolean;
    run?: SubagentRun;
    blockedReason?: string;
    report?: DefenderReport;
  }> {
    const role: SubagentRole = params.role === "defender" ? "defender" : "worker";
    const backendKind: BackendKind =
      params.backendKind ?? (role === "defender" ? "docker" : "local");

    if (!params.skipSpawnGate) {
      const spawnGate = await this.gate(
        {
          agentId: params.agentId,
          sessionId: params.sessionId,
          toolName: "subagent_spawn",
          requiredCapability: "subagents.spawn",
          args: { task: params.task, backendKind, role },
          backend: backendKind,
          regulatoryMode: params.regulatoryMode,
        },
        params.approval
      );
      if (!spawnGate.allowed) {
        return { spawned: false, blockedReason: spawnGate.reason };
      }
    }

    if (backendKind === "docker" || backendKind === "ssh") {
      const capability: CapabilityKey =
        backendKind === "docker" ? "backends.docker" : "backends.ssh";
      const backendGate = await this.gate(
        {
          agentId: params.agentId,
          sessionId: params.sessionId,
          toolName: `backend_${backendKind}`,
          requiredCapability: capability,
          args: { backendKind },
          backend: backendKind,
          regulatoryMode: params.regulatoryMode,
        },
        params.approval
      );
      if (!backendGate.allowed) {
        return { spawned: false, blockedReason: backendGate.reason };
      }
    }

    let backend: ExecutionBackend;
    if (backendKind === "docker") {
      const dockerOptions: DockerBackendOptions = {
        ...this.options.docker,
        ...(role === "defender"
          ? {
              hardened: true,
              networkMode: "none" as const,
              readOnlyRootfs: true,
              capDrop: ["ALL"],
              workspaceMode: "ro" as const,
              user: this.options.docker?.user ?? "65534:65534",
              pidsLimit: this.options.docker?.pidsLimit ?? 64,
              securityOpt: this.options.docker?.securityOpt ?? ["no-new-privileges"],
            }
          : {}),
      };
      backend = new DockerBackend(dockerOptions);
    } else if (backendKind === "ssh") {
      const sshConfig =
        params.sshConfig ?? this.options.sshConfigs?.default;
      if (!sshConfig) {
        return {
          spawned: false,
          blockedReason: "No SSH configuration provided for subagent.",
        };
      }
      backend = new SshBackend(sshConfig, this.options.sshBackendOptions);
    } else {
      backend = new LocalBackend();
    }

    const runId = `sub_${crypto.randomBytes(6).toString("hex")}`;
    const isolatedPath = path.resolve(this.rootWorkspace, "subagents", runId);
    // Defenders inspect the parent workspace read-only. Workers keep an isolated directory.
    const workspacePath = role === "defender" ? path.resolve(this.rootWorkspace) : isolatedPath;
    try {
      if (role !== "defender") {
        await backend.init(workspacePath);
      } else {
        await fs.mkdir(isolatedPath, { recursive: true });
        await backend.init(workspacePath);
      }
    } catch (err: unknown) {
      if (backendKind === "docker") {
        const code =
          err instanceof DockerBackendError ? err.code : "DOCKER_ISOLATION_FAILED";
        const detail = err instanceof Error ? err.message : "Docker isolation failed";
        return {
          spawned: false,
          blockedReason: detail.includes(code) ? detail : `${code}: ${detail}`,
        };
      }
      throw err;
    }

    const parentCapabilities = this.enabledCapabilities();
    const childCapabilities = intersectCapabilities(
      parentCapabilities,
      params.capabilities,
      role
    );
    const snapshot = snapshotFromKeys(childCapabilities);
    const budgetDefaults = role === "defender" ? DEFENDER_BUDGET : WORKER_BUDGET;
    const budget: SubagentBudget = {
      ...budgetDefaults,
      ...this.options.defaultBudget,
      ...params.budget,
    };
    const childPolicy = new PolicyEngine(
      narrowedSettings(this.policy.getSettings(), childCapabilities, workspacePath),
      { audit: this.policy.getAuditLog() }
    );

    const run: SubagentRun = {
      runId,
      parentSessionId: params.sessionId,
      workspacePath,
      backend,
      createdAt: new Date().toISOString(),
      task: params.task,
      role,
      status: "running",
      allowedCapabilities: childCapabilities,
      capabilitySnapshot: snapshot,
      abortController: new AbortController(),
      budget,
      policy: childPolicy,
    };
    this.active.set(runId, run);
    this.records.set(runId, run);

    const evidence = {
      subagentId: runId,
      role,
      parentCapabilities,
      childCapabilities,
    };
    this.policy.getAuditLog().append({
      sessionId: params.sessionId,
      agentId: params.agentId,
      toolName: "subagent_spawn",
      hookId: "subagent",
      outcome: "allow",
      code: "CAPABILITY_NARROWED",
      reason: JSON.stringify(evidence),
      evidenceSha256: hashCapabilityEvidence(evidence),
    });

    this.emit({ type: "spawned", record: this.toPublic(run) });

    if (role === "defender" && this.options.runner) {
      const completion = this.executeDefender(run);
      this.completions.set(runId, completion);
      if (params.wait !== false) {
        const report = await completion;
        return { spawned: true, run, report };
      }
    }

    return { spawned: true, run };
  }

  private async executeDefender(run: SubagentRun): Promise<DefenderReport | undefined> {
    const runner = this.options.runner;
    if (!runner) return undefined;

    const timeout = setTimeout(() => {
      if (!run.abortController.signal.aborted) run.abortController.abort();
    }, run.budget.timeoutMs);
    timeout.unref?.();

    try {
      const report = await runner({
        run,
        signal: run.abortController.signal,
        policy: run.policy,
        budget: run.budget,
      });
      if (run.status === "killed") return report;
      run.report = report;
      run.status = "completed";
      this.active.delete(run.runId);
      await run.backend.teardown().catch(() => undefined);
      this.emit({
        type: "completed",
        record: this.toPublic(run),
        report,
      });
      return report;
    } catch (err: unknown) {
      if (run.status === "killed" || run.abortController.signal.aborted) {
        return run.report;
      }
      run.status = "failed";
      this.active.delete(run.runId);
      await run.backend.teardown().catch(() => undefined);
      const detail = err instanceof Error ? err.message : "Defender run failed";
      const report: DefenderReport = { summary: detail, findings: [] };
      run.report = report;
      this.emit({ type: "completed", record: this.toPublic(run), report });
      return report;
    } finally {
      clearTimeout(timeout);
    }
  }

  async waitFor(runId: string): Promise<DefenderReport | undefined> {
    return this.completions.get(runId);
  }

  async runShell(
    runId: string,
    command: string,
    opts: {
      cwd?: string;
      timeoutMs?: number;
      env?: Record<string, string>;
      regulatoryMode?: boolean;
      approval?: ApprovalResolver;
      sessionId?: string;
    } = {}
  ): Promise<ExecResult> {
    const run = this.active.get(runId);
    if (!run) {
      return {
        exitCode: 127,
        stdout: "",
        stderr: `Unknown subagent run: ${runId}`,
      };
    }

    if (
      run.status === "killed" ||
      !run.capabilitySnapshot["shell.localExec"] ||
      !run.allowedCapabilities.includes("shell.localExec")
    ) {
      return {
        exitCode: 126,
        stdout: "",
        stderr:
          "CAPABILITY_NARROWED: shell.localExec was not available to the parent at spawn time.",
      };
    }

    const gate = await this.gate(
      {
        agentId: `subagent:${runId}`,
        sessionId: opts.sessionId ?? run.parentSessionId,
        toolName: "shell_exec",
        requiredCapability: "shell.localExec",
        args: { command, cwd: opts.cwd },
        backend: run.backend.kind,
        regulatoryMode: opts.regulatoryMode ?? false,
      },
      opts.approval
    );
    if (!gate.allowed) {
      return {
        exitCode: 126,
        stdout: "",
        stderr: gate.reason ?? "Blocked by policy",
      };
    }

    try {
      return await run.backend.exec(command, {
        cwd: opts.cwd,
        timeoutMs: opts.timeoutMs,
        env: opts.env,
        signal: run.abortController.signal,
      });
    } catch (err: unknown) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: err instanceof Error ? err.message : "Execution failed",
      };
    }
  }

  async kill(
    subagentId: string,
    opts: { sessionId: string; agentId: string; reason?: string }
  ): Promise<{
    killed: boolean;
    record?: SubagentPublicRecord;
    terminationVerified: boolean;
    reason?: string;
  }> {
    const run = this.records.get(subagentId);
    if (!run) {
      return {
        killed: false,
        terminationVerified: false,
        reason: `Unknown subagent: ${subagentId}`,
      };
    }
    if (run.status === "killed") {
      return {
        killed: true,
        record: this.toPublic(run),
        terminationVerified: run.terminationVerified ?? false,
      };
    }

    run.capabilitySnapshot = emptySnapshot();
    run.allowedCapabilities = [];
    run.policy.updateSettings(
      narrowedSettings(this.policy.getSettings(), [], run.workspacePath)
    );
    run.abortController.abort();

    try {
      await run.backend.teardown();
    } catch {
      // Verification below records whether the process actually stopped.
    }

    this.policy.getAuditLog().append({
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      toolName: "subagent.kill",
      hookId: "subagent",
      outcome: "allow",
      code: "SUBAGENT_KILLED",
      reason: opts.reason ?? `Subagent ${subagentId} killed`,
    });

    let terminationVerified = false;
    try {
      terminationVerified = run.backend.verifyTerminated
        ? await run.backend.verifyTerminated()
        : true;
    } catch {
      terminationVerified = false;
    }

    this.policy.getAuditLog().append({
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      toolName: "subagent.kill",
      hookId: "subagent",
      outcome: terminationVerified ? "allow" : "block",
      code: terminationVerified
        ? "SUBAGENT_TERMINATION_VERIFIED"
        : "SUBAGENT_TERMINATION_UNVERIFIED",
      reason: terminationVerified
        ? `Subagent ${subagentId} termination verified`
        : `Subagent ${subagentId} termination could not be verified`,
    });

    run.status = "killed";
    run.killedAt = new Date().toISOString();
    run.terminationVerified = terminationVerified;
    this.active.delete(subagentId);

    const record = this.toPublic(run);
    this.emit({ type: "killed", record });
    return { killed: true, record, terminationVerified };
  }

  async teardown(runId: string): Promise<void> {
    const run = this.active.get(runId) ?? this.records.get(runId);
    if (!run) return;
    if (run.status === "running") {
      await run.backend.teardown();
      if (run.status === "running") run.status = "completed";
    }
    this.active.delete(runId);
  }

  async teardownAll(): Promise<void> {
    for (const id of [...this.active.keys()]) {
      await this.teardown(id);
    }
  }
}
