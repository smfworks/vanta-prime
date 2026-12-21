import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AuditLog,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
  type AuditEventRow,
  type PolicyVerdict,
  type ToolCallContext,
  type ToolPolicyHook,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  PLUGIN_POLICY_HOOK_PRIORITY,
  PluginManager,
  applyTightenOnlyBeforeHook,
  evaluatePluginVerifyChecks,
  isPluginError,
  readPluginManifestFile,
  type PluginHealthReport,
  type PluginInspectResult,
  type PluginPermissions,
} from "@vanta-prime/plugins";
import {
  Verifier,
  createProposal,
  type VerificationVerdict,
} from "@vanta-prime/verify";

export interface PluginTestHarnessOptions {
  host?: "process" | "in-process";
  sessionId?: string;
}

export interface InstallAndEnableOptions {
  bundled?: boolean;
}

export interface InvokeToolOptions {
  approvalSatisfied?: boolean;
  sessionId?: string;
  agentId?: string;
}

export interface InvokeToolResult {
  policy: PolicyVerdict;
  verifier?: VerificationVerdict;
  approvalRequired: boolean;
  output?: string;
  executed: boolean;
  audit: AuditEventRow[];
}

export interface PolicyHookContext {
  pluginId?: string;
  toolName: string;
  args: Record<string, unknown>;
  output?: string;
  phase?: "before" | "after";
  sessionId?: string;
  agentId?: string;
}

function isPidAlive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export class PluginTestHarness {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly workspaceRoot: string;
  readonly audit: AuditLog;
  readonly policy: PolicyEngine;
  readonly verifier: Verifier;
  readonly manager: PluginManager;
  readonly hostKind: "process" | "in-process";
  private settings: VantaSecuritySettings;
  private readonly sessionId: string;
  private readonly trackedPids = new Set<number>();
  private disposed = false;
  private enabledPluginId?: string;

  private constructor(options: PluginTestHarnessOptions = {}) {
    this.hostKind = options.host ?? "process";
    this.sessionId = options.sessionId ?? "plugin-sdk-test";
    this.rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-plugin-sdk-"));
    this.stateDir = path.join(this.rootDir, "plugins");
    this.workspaceRoot = path.join(this.rootDir, "workspace");
    fs.mkdirSync(this.workspaceRoot, { recursive: true, mode: 0o700 });
    this.audit = new AuditLog(path.join(this.rootDir, "audit.sqlite"));
    this.settings = loadDefaultSettings(this.workspaceRoot);
    this.policy = new PolicyEngine(this.settings, {
      audit: this.audit,
      hookTimeoutMs: 10_000,
    });
    this.verifier = new Verifier({
      policy: this.policy,
      workspaceRoot: this.workspaceRoot,
    });
    this.manager = new PluginManager({
      stateDir: this.stateDir,
      audit: this.audit,
      getSettings: () => this.settings,
      sessionId: this.sessionId,
      host: {
        timeouts: {
          activateMs: 5_000,
          deactivateMs: 2_000,
          healthMs: 2_000,
          rpcMs: 5_000,
        },
      },
    });
  }

  static async create(
    options: PluginTestHarnessOptions = {}
  ): Promise<PluginTestHarness> {
    return new PluginTestHarness(options);
  }

  async installAndEnable(
    pluginDir: string,
    grants?: Partial<PluginPermissions>,
    options: InstallAndEnableOptions = {}
  ): Promise<PluginInspectResult> {
    this.assertOpen();
    const bundled = options.bundled === true || this.hostKind === "in-process";
    const installed = this.manager.install(pluginDir, { bundled, actor: "operator" });
    this.enableGrantedCapabilities(grants ?? installed.requestedPermissions);
    const enabled = await this.manager.enable(installed.id, {
      actor: "operator",
      approvedPermissions: grants ?? installed.requestedPermissions,
    });
    this.enabledPluginId = enabled.id;
    this.trackHostPid(enabled.id);
    this.syncPolicyHooks();
    return enabled;
  }

  async invokeTool(
    toolName: string,
    args: Record<string, unknown>,
    opts: InvokeToolOptions = {}
  ): Promise<InvokeToolResult> {
    this.assertOpen();
    const beforeCount = this.audit.listAll().length;
    const tool = this.manager.extensions.tools.get(toolName);
    if (!tool) {
      throw new Error(`Plugin tool '${toolName}' is not registered.`);
    }

    const sessionId = opts.sessionId ?? this.sessionId;
    const agentId = opts.agentId ?? "plugin-sdk";
    const ctx: ToolCallContext = {
      agentId,
      sessionId,
      toolName,
      requiredCapability: tool.requiredCapabilities[0],
      requiredCapabilities: tool.requiredCapabilities,
      args,
      backend: "local",
      regulatoryMode: false,
    };

    let policy = await this.policy.evaluate(ctx, {
      approvalSatisfied: opts.approvalSatisfied === true,
    });
    if (tool.askOnly && policy.action === "allow") {
      policy = {
        ...policy,
        action: "require_approval",
        approval: {
          hookId: "plugin.ask-only",
          capability: tool.requiredCapabilities[0],
          summary: `Approve plugin tool '${tool.name}' (tools without verify checks are ask-only)`,
          riskLevel: "high",
        },
      };
    }

    if (policy.action === "block") {
      return {
        policy,
        approvalRequired: false,
        executed: false,
        audit: this.audit.listAll().slice(beforeCount),
      };
    }

    if (policy.action === "require_approval" && opts.approvalSatisfied !== true) {
      return {
        policy,
        approvalRequired: true,
        executed: false,
        audit: this.audit.listAll().slice(beforeCount),
      };
    }

    const proposal = createProposal({
      sessionId,
      origin: agentId,
      toolName,
      args: policy.args,
    });
    this.verifier.persistProposal(proposal);
    const verifier = await this.verifier.verify(
      proposal,
      {
        name: tool.name,
        requiredCapabilities: tool.requiredCapabilities,
        verify: tool.verify?.length
          ? (toolArgs) => evaluatePluginVerifyChecks(tool.verify!, toolArgs)
          : undefined,
      },
      {
        sessionId,
        agentId,
        origin: agentId,
        workspaceRoot: this.workspaceRoot,
        requiredCapabilities: tool.requiredCapabilities,
        approvalSatisfied:
          opts.approvalSatisfied === true || policy.action !== "require_approval",
      }
    );

    if (verifier.status !== "pass") {
      this.audit.append({
        sessionId,
        agentId,
        toolName,
        hookId: "verify",
        outcome: "block",
        code: "VERIFY_FAIL",
        reason: verifier.reasons.join("; ") || "Verification failed",
        evidenceSha256: verifier.evidenceSha256,
      });
      return {
        policy,
        verifier,
        approvalRequired: false,
        executed: false,
        audit: this.audit.listAll().slice(beforeCount),
      };
    }

    this.audit.append({
      sessionId,
      agentId,
      toolName,
      hookId: "verify",
      outcome: "allow",
      code: "VERIFY_PASS",
      reason: `Proposal ${proposal.id} passed verification`,
      evidenceSha256: verifier.evidenceSha256,
    });

    const output = await this.manager.executeTool(toolName, policy.args);
    return {
      policy,
      verifier,
      approvalRequired: false,
      output,
      executed: true,
      audit: this.audit.listAll().slice(beforeCount),
    };
  }

  async runPolicyHook(hookCtx: PolicyHookContext): Promise<unknown> {
    this.assertOpen();
    const pluginId = hookCtx.pluginId ?? this.enabledPluginId;
    if (!pluginId) {
      throw new Error("No enabled plugin is available for policy hook execution.");
    }
    const phase = hookCtx.phase ?? "before";
    if (phase === "after") {
      return this.manager.call(pluginId, "policyHooks.afterToolCall", {
        toolName: hookCtx.toolName,
        args: hookCtx.args,
        output: hookCtx.output ?? "",
        sessionId: hookCtx.sessionId ?? this.sessionId,
        agentId: hookCtx.agentId ?? "plugin-sdk",
      });
    }
    return this.manager.call(pluginId, "policyHooks.beforeToolCall", {
      toolName: hookCtx.toolName,
      args: hookCtx.args,
      sessionId: hookCtx.sessionId ?? this.sessionId,
      agentId: hookCtx.agentId ?? "plugin-sdk",
    });
  }

  async checkHealth(pluginId?: string): Promise<PluginHealthReport[]> {
    this.assertOpen();
    return this.manager.checkHealth(pluginId ?? this.enabledPluginId);
  }

  async assertUndeclaredPermissionFails(
    pluginDir: string,
    grants?: Partial<PluginPermissions>
  ): Promise<void> {
    this.assertOpen();
    const manifest = readPluginManifestFile(pluginDir);
    const bundled = this.hostKind === "in-process" || manifest.runtime === "in-process";
    const installed = this.manager.install(pluginDir, { bundled, actor: "operator" });
    try {
      await this.manager.enable(installed.id, {
        actor: "operator",
        approvedPermissions: grants ?? installed.requestedPermissions,
      });
      throw new Error(
        `Expected plugin '${installed.id}' to fail enable with an undeclared permission.`
      );
    } catch (err: unknown) {
      if (err instanceof Error && err.message.startsWith("Expected plugin")) throw err;
      if (!isPluginError(err) || err.code !== "PLUGIN_PERMISSION_UNDECLARED") {
        throw err;
      }
    } finally {
      try {
        await this.manager.remove(installed.id, { actor: "operator" });
      } catch {
        // Best-effort cleanup after a failed enable.
      }
    }
  }

  async assertAskOnlyWithoutVerify(toolName: string): Promise<void> {
    this.assertOpen();
    const tool = this.manager.extensions.tools.get(toolName);
    if (!tool) {
      throw new Error(`Plugin tool '${toolName}' is not registered.`);
    }
    if (!tool.askOnly) {
      throw new Error(`Expected plugin tool '${toolName}' to be ask-only without verify checks.`);
    }
    const result = await this.invokeTool(toolName, {});
    if (!result.approvalRequired || result.executed) {
      throw new Error(
        `Expected ask-only tool '${toolName}' to require approval before execution.`
      );
    }
  }

  assertTightenOnlyHook(input?: {
    currentAction?: "allow" | "block" | "require_approval";
    hookResult?: unknown;
  }): void {
    const currentAction = input?.currentAction ?? "block";
    const current =
      currentAction === "block"
        ? {
            action: "block" as const,
            args: {},
            blockedBy: {
              hookId: "builtin",
              code: "CAPABILITY_DISABLED",
              reason: "capability off",
              severity: "warn" as const,
            },
          }
        : currentAction === "require_approval"
          ? {
              action: "require_approval" as const,
              args: {},
              approval: {
                hookId: "builtin",
                summary: "approval required",
                riskLevel: "high" as const,
              },
            }
          : { action: "allow" as const, args: {} };
    const tightened = applyTightenOnlyBeforeHook({
      current,
      hookResult: input?.hookResult ?? { action: "pass" },
    });
    if (currentAction === "block" && tightened.verdict.action !== "block") {
      throw new Error("Plugin policy hook weakened a built-in deny.");
    }
    if (
      currentAction === "require_approval" &&
      tightened.verdict.action === "allow"
    ) {
      throw new Error("Plugin policy hook weakened a built-in approval requirement.");
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const pids = [...this.trackedPids].filter((pid) => pid !== process.pid);
    if (this.hostKind === "process") {
      for (const record of this.manager.list()) {
        const pid = this.manager.hosts.get(record.id)?.pid();
        if (pid && pid !== process.pid) pids.push(pid);
      }
    }
    await this.manager.shutdownAll();
    for (const pid of pids) {
      await waitFor(() => !isPidAlive(pid));
      if (isPidAlive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Process already exited.
        }
      }
    }
    this.audit.close();
    fs.rmSync(this.rootDir, { recursive: true, force: true });
  }

  private enableGrantedCapabilities(grants: Partial<PluginPermissions>): void {
    const capabilities = Object.fromEntries(
      (grants.capabilities ?? []).map((capability) => [
        capability,
        { enabled: true, approval: "allow" as const },
      ])
    );
    this.settings = applySettingsPatch(
      this.settings,
      {
        capabilities,
        network: grants.network?.length ? { allowlist: grants.network } : undefined,
      },
      this.workspaceRoot
    );
    this.policy.updateSettings(this.settings);
  }

  private syncPolicyHooks(): void {
    const pluginsWithHooks = new Set(
      this.manager.extensions.policyHooks.list().map((hook) => hook.pluginId)
    );
    for (const pluginId of pluginsWithHooks) {
      const hookId = `plugin.policy.${pluginId}`;
      const descriptors = this.manager.extensions.policyHooks.listForPlugin(pluginId);
      const hook: ToolPolicyHook = {
        id: hookId,
        priority: PLUGIN_POLICY_HOOK_PRIORITY,
        beforeToolCall: async (ctx) => {
          if (!descriptors.some((entry) => entry.beforeToolCall)) {
            return { action: "allow" };
          }
          const result = await this.manager.call(pluginId, "policyHooks.beforeToolCall", {
            toolName: ctx.toolName,
            args: ctx.args,
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
          });
          const tightened = applyTightenOnlyBeforeHook({
            current: { action: "allow", args: ctx.args },
            hookResult: result,
          });
          if (tightened.verdict.action === "block") {
            return {
              action: "block",
              code: tightened.verdict.blockedBy?.code ?? "PLUGIN_HOOK_BLOCKED",
              reason:
                tightened.verdict.blockedBy?.reason ??
                "Plugin policy hook blocked the tool call.",
              severity: tightened.verdict.blockedBy?.severity ?? "warn",
            };
          }
          if (tightened.verdict.action === "require_approval") {
            return {
              action: "require_approval",
              summary:
                tightened.verdict.approval?.summary ??
                "Plugin policy hook requires approval.",
              riskLevel: tightened.verdict.approval?.riskLevel ?? "high",
            };
          }
          return { action: "allow" };
        },
      };
      this.policy.registerHook(hook);
    }
  }

  private trackHostPid(pluginId: string): void {
    const pid = this.manager.hosts.get(pluginId)?.pid();
    if (pid && this.hostKind === "process") this.trackedPids.add(pid);
  }

  private assertOpen(): void {
    if (this.disposed) {
      throw new Error("Plugin test harness has already been disposed.");
    }
  }
}

export async function createPluginTestHarness(
  options: PluginTestHarnessOptions = {}
): Promise<PluginTestHarness> {
  return PluginTestHarness.create(options);
}
