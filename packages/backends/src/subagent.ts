import crypto from "node:crypto";
import path from "node:path";
import type { ConnectConfig } from "ssh2";
import {
  CAPABILITY_KEYS,
  effectiveMode,
  type CapabilityKey,
  type PolicyEngine,
} from "@vanta-prime/policy";
import {
  DockerBackend,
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

export interface SubagentRun {
  runId: string;
  parentSessionId: string;
  workspacePath: string;
  backend: ExecutionBackend;
  createdAt: string;
  task: string;
  /** Capabilities the parent had enabled at spawn time (no escalation later). */
  allowedCapabilities: CapabilityKey[];
}

export interface SubagentManagerOptions {
  docker?: DockerBackendOptions;
  sshConfigs?: Record<string, ConnectConfig>;
  /** Test seam for the SSH transport. */
  sshBackendOptions?: SshBackendOptions;
}

export class SubagentManager {
  private active = new Map<string, SubagentRun>();

  constructor(
    private readonly rootWorkspace: string,
    private readonly policy: PolicyEngine,
    private readonly options: SubagentManagerOptions = {}
  ) {}

  listActive(): SubagentRun[] {
    return [...this.active.values()];
  }

  get(runId: string): SubagentRun | undefined {
    return this.active.get(runId);
  }

  private enabledCapabilities(): CapabilityKey[] {
    const settings = this.policy.getSettings();
    return CAPABILITY_KEYS.filter((key) => effectiveMode(settings, key) !== "deny");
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
    backendKind: BackendKind;
    regulatoryMode: boolean;
    approval?: ApprovalResolver;
    sshConfig?: ConnectConfig;
    /** Runtime already evaluated subagent_spawn and any operator approval. */
    skipSpawnGate?: boolean;
  }): Promise<{ spawned: boolean; run?: SubagentRun; blockedReason?: string }> {
    if (!params.skipSpawnGate) {
      const spawnGate = await this.gate(
        {
          agentId: params.agentId,
          sessionId: params.sessionId,
          toolName: "subagent_spawn",
          requiredCapability: "subagents.spawn",
          args: { task: params.task, backendKind: params.backendKind },
          backend: params.backendKind,
          regulatoryMode: params.regulatoryMode,
        },
        params.approval
      );
      if (!spawnGate.allowed) {
        return { spawned: false, blockedReason: spawnGate.reason };
      }
    }

    if (params.backendKind === "docker" || params.backendKind === "ssh") {
      const capability: CapabilityKey =
        params.backendKind === "docker" ? "backends.docker" : "backends.ssh";
      const backendGate = await this.gate(
        {
          agentId: params.agentId,
          sessionId: params.sessionId,
          toolName: `backend_${params.backendKind}`,
          requiredCapability: capability,
          args: { backendKind: params.backendKind },
          backend: params.backendKind,
          regulatoryMode: params.regulatoryMode,
        },
        params.approval
      );
      if (!backendGate.allowed) {
        return { spawned: false, blockedReason: backendGate.reason };
      }
    }

    let backend: ExecutionBackend;
    if (params.backendKind === "docker") {
      backend = new DockerBackend(this.options.docker);
    } else if (params.backendKind === "ssh") {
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
    const workspacePath = path.resolve(this.rootWorkspace, "subagents", runId);
    await backend.init(workspacePath);

    const run: SubagentRun = {
      runId,
      parentSessionId: params.sessionId,
      workspacePath,
      backend,
      createdAt: new Date().toISOString(),
      task: params.task,
      allowedCapabilities: this.enabledCapabilities(),
    };
    this.active.set(runId, run);
    return { spawned: true, run };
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

    if (!run.allowedCapabilities.includes("shell.localExec")) {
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
      });
    } catch (err: unknown) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: err instanceof Error ? err.message : "Execution failed",
      };
    }
  }

  async teardown(runId: string): Promise<void> {
    const run = this.active.get(runId);
    if (!run) return;
    await run.backend.teardown();
    this.active.delete(runId);
  }

  async teardownAll(): Promise<void> {
    for (const id of [...this.active.keys()]) {
      await this.teardown(id);
    }
  }
}
