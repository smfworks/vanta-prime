import { useState } from "react";
import {
  gateStatus,
  receiptInputSha256,
  receiptOutputSha256,
  shortHash,
  statusTone,
  worktreeStatus,
  type DiscoveredWorkflowShape,
  type WorkflowRunShape,
  type WorkflowValidationShape,
  type WorkflowsVcsTab,
  type WorktreeDiffShape,
  type WorktreeShape,
} from "../workflowsUi.js";
import { IconBranch, IconRefresh } from "./icons.js";
import { SectionTitle } from "./primitives.js";

const BADGE_TONES = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
} as const;

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      data-workflow-status={status}
      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] ${BADGE_TONES[statusTone(status)]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function WorkflowsVcsPanel({
  lockdownActive,
  workflows,
  runs,
  worktrees,
  selectedWorkflow,
  selectedRun,
  selectedWorktree,
  validation,
  diff,
  inputsJson,
  worktreeError,
  pushNotice,
  busy,
  onRefresh,
  onSelectWorkflow,
  onSelectRun,
  onSelectWorktree,
  onInputsJson,
  onValidate,
  onRun,
  onCancel,
  onInspectDiff,
  onRemoveWorktree,
  onRemotePush,
}: {
  lockdownActive: boolean;
  workflows: DiscoveredWorkflowShape[];
  runs: WorkflowRunShape[];
  worktrees: WorktreeShape[];
  selectedWorkflow: DiscoveredWorkflowShape | null;
  selectedRun: WorkflowRunShape | null;
  selectedWorktree: WorktreeShape | null;
  validation: WorkflowValidationShape | null;
  diff: WorktreeDiffShape | null;
  inputsJson: string;
  worktreeError: string;
  pushNotice: string;
  busy: boolean;
  onRefresh: () => void;
  onSelectWorkflow: (path: string) => void;
  onSelectRun: (runId: string) => void;
  onSelectWorktree: (runId: string) => void;
  onInputsJson: (value: string) => void;
  onValidate: () => void;
  onRun: () => void;
  onCancel: (runId: string) => void;
  onInspectDiff: (runId: string) => void;
  onRemoveWorktree: (runId: string) => void;
  onRemotePush: (runId: string) => void;
}) {
  const [tab, setTab] = useState<WorkflowsVcsTab>("workflows");
  const declaredCapabilities = validation?.ok ? (validation.workflow?.capabilities ?? []) : [];
  const budgetProfile =
    validation?.ok
      ? (validation.budget?.profile ?? validation.workflow?.budget.profile ?? "—")
      : "—";

  return (
    <section id="workflows" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconBranch />}
          kicker="Declarative runs and isolated git"
          title="Workflows & VCS"
          meta={`${workflows.length} workflows · ${runs.length} runs · ${worktrees.length} worktrees`}
        />
        <button
          type="button"
          onClick={onRefresh}
          className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
        >
          <IconRefresh className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      <div className="space-y-4 p-5">
        {lockdownActive ? (
          <p
            data-workflows-lockdown="panel"
            className="rounded-xl border border-vp-block/40 bg-vp-block/10 px-3 py-2 text-xs text-vp-block"
          >
            Integrity lockdown is active. New workflow runs, mutating worktree operations, and
            remote push are blocked.
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Workflows and VCS views">
          {(
            [
              ["workflows", "Workflows"],
              ["worktrees", "Worktrees & Diff-First VCS"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium ${
                tab === id
                  ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                  : "vp-button-ghost"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "workflows" ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Discovered workflows
              </h3>
              {workflows.length === 0 ? (
                <p className="text-xs text-vp-muted">No *.vanta.yaml files discovered.</p>
              ) : (
                <ul className="space-y-2">
                  {workflows.map((workflow) => (
                    <li key={workflow.path}>
                      <button
                        type="button"
                        data-workflow-path={workflow.path}
                        onClick={() => onSelectWorkflow(workflow.path)}
                        className={`w-full cursor-pointer rounded-xl border px-3 py-2 text-left ${
                          selectedWorkflow?.path === workflow.path
                            ? "border-vp-electric/40 bg-vp-electric/10"
                            : "border-vp-border/70 bg-vp-void/40"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs text-vp-text">
                            {workflow.name ?? workflow.path}
                          </span>
                          <StatusBadge status={workflow.valid ? "valid" : "invalid"} />
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-vp-muted">
                          {workflow.path}
                          {workflow.version ? ` · v${workflow.version}` : ""}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Validation and run
              </h3>
              {selectedWorkflow ? (
                <div className="space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/40 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-vp-text">{selectedWorkflow.path}</span>
                    <StatusBadge
                      status={
                        validation
                          ? validation.ok
                            ? "valid"
                            : "invalid"
                          : selectedWorkflow.valid
                            ? "valid"
                            : "invalid"
                      }
                    />
                  </div>
                  {selectedWorkflow.description ? (
                    <p className="text-xs text-vp-muted">{selectedWorkflow.description}</p>
                  ) : null}
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <div className="font-mono text-[9px] uppercase tracking-[0.14em] text-vp-muted">
                        Declared capabilities
                      </div>
                      <p
                        data-workflow-capabilities="declared"
                        className="mt-1 font-mono text-[11px] text-vp-text"
                      >
                        {declaredCapabilities.length > 0
                          ? declaredCapabilities.join(", ")
                          : validation?.ok
                            ? "(none)"
                            : "Validate to inspect"}
                      </p>
                    </div>
                    <div>
                      <div className="font-mono text-[9px] uppercase tracking-[0.14em] text-vp-muted">
                        Budget profile
                      </div>
                      <p
                        data-workflow-budget="profile"
                        className="mt-1 font-mono text-[11px] text-vp-text"
                      >
                        {budgetProfile}
                      </p>
                    </div>
                  </div>
                  {validation && !validation.ok ? (
                    <ul className="space-y-1 text-xs text-vp-block">
                      {(validation.errors ?? []).map((error, index) => (
                        <li key={`${error.message}-${index}`}>{error.message}</li>
                      ))}
                    </ul>
                  ) : null}
                  <label className="block text-[10px] uppercase tracking-[0.14em] text-vp-muted">
                    Inputs JSON
                    <textarea
                      data-workflow-inputs="json"
                      value={inputsJson}
                      onChange={(event) => onInputsJson(event.target.value)}
                      rows={4}
                      className="mt-1 w-full rounded-lg border border-vp-border/70 bg-vp-void/70 px-3 py-2 font-mono text-xs text-vp-text"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={onValidate}
                      className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium"
                    >
                      Validate
                    </button>
                    <button
                      type="button"
                      disabled={busy || lockdownActive}
                      onClick={onRun}
                      className="cursor-pointer rounded-lg border border-vp-electric/40 bg-vp-electric/10 px-3 py-1.5 text-[10px] font-medium text-vp-electric disabled:opacity-50"
                    >
                      Run
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-vp-muted">Select a workflow to validate or run it.</p>
              )}
            </div>

            <div className="space-y-3 lg:col-span-2">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Run history
              </h3>
              {runs.length === 0 ? (
                <p className="text-xs text-vp-muted">No workflow runs yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-left text-xs">
                    <thead className="font-mono text-[9px] uppercase tracking-[0.14em] text-vp-muted">
                      <tr>
                        <th className="px-2 py-2">Run</th>
                        <th className="px-2 py-2">Workflow</th>
                        <th className="px-2 py-2">State</th>
                        <th className="px-2 py-2">inputSha256</th>
                        <th className="px-2 py-2">outputSha256</th>
                        <th className="px-2 py-2">Gate</th>
                        <th className="px-2 py-2">Controls</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.map((run) => (
                        <tr
                          key={run.runId}
                          data-workflow-run={run.runId}
                          className="border-t border-vp-border/50"
                        >
                          <td className="px-2 py-2">
                            <button
                              type="button"
                              onClick={() => onSelectRun(run.runId)}
                              className="cursor-pointer font-mono text-[11px] text-vp-electric"
                            >
                              {run.runId}
                            </button>
                          </td>
                          <td className="px-2 py-2 font-mono text-[11px]">{run.workflowName}</td>
                          <td className="px-2 py-2">
                            <StatusBadge status={run.state} />
                          </td>
                          <td
                            className="px-2 py-2 font-mono text-[10px]"
                            data-receipt-input={run.runId}
                            title={receiptInputSha256(run)}
                          >
                            {shortHash(receiptInputSha256(run))}
                          </td>
                          <td
                            className="px-2 py-2 font-mono text-[10px]"
                            data-receipt-output={run.runId}
                            title={receiptOutputSha256(run) ?? undefined}
                          >
                            {shortHash(receiptOutputSha256(run))}
                          </td>
                          <td className="px-2 py-2">
                            <StatusBadge status={gateStatus(run)} />
                          </td>
                          <td className="px-2 py-2">
                            {run.state === "running" || run.state === "pending" ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => onCancel(run.runId)}
                                className="cursor-pointer rounded-lg border border-vp-block/40 px-2 py-1 text-[10px] text-vp-block"
                              >
                                Cancel
                              </button>
                            ) : (
                              <span className="text-[10px] text-vp-muted">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {selectedRun ? (
                <div
                  data-workflow-run-detail={selectedRun.runId}
                  className="rounded-xl border border-vp-border/70 bg-vp-void/40 p-3 font-mono text-[11px] text-vp-muted"
                >
                  <div>receiptHash: {selectedRun.receipt?.receiptHash ?? "—"}</div>
                  <div>inputSha256: {receiptInputSha256(selectedRun)}</div>
                  <div>outputSha256: {receiptOutputSha256(selectedRun) ?? "—"}</div>
                  <div>gate: {gateStatus(selectedRun)}</div>
                  {selectedRun.error ? <div className="text-vp-block">{selectedRun.error}</div> : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Active run worktrees
              </h3>
              {worktreeError ? (
                <p
                  data-worktree-error="list"
                  className="rounded-xl border border-vp-warn/40 bg-vp-warn/10 px-3 py-2 text-xs text-vp-warn"
                >
                  {worktreeError}
                </p>
              ) : null}
              {worktrees.length === 0 ? (
                <p className="text-xs text-vp-muted">No active run worktrees.</p>
              ) : (
                <ul className="space-y-2">
                  {worktrees.map((worktree) => (
                    <li key={worktree.runId}>
                      <button
                        type="button"
                        data-worktree-run={worktree.runId}
                        onClick={() => onSelectWorktree(worktree.runId)}
                        className={`w-full cursor-pointer rounded-xl border px-3 py-2 text-left ${
                          selectedWorktree?.runId === worktree.runId
                            ? "border-vp-electric/40 bg-vp-electric/10"
                            : "border-vp-border/70 bg-vp-void/40"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs text-vp-text">{worktree.runId}</span>
                          <StatusBadge status={worktreeStatus(worktree, runs)} />
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-vp-muted">
                          {worktree.branch}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-vp-muted">
                Diff-first preview
              </h3>
              <p
                data-vcs-push-policy="notice"
                className="rounded-xl border border-vp-warn/40 bg-vp-warn/10 px-3 py-2 text-xs text-vp-warn"
              >
                Remote push (`vcs.remotePush`) requires both the capability and explicit human
                approval bound to the current diff. Integrity lockdown blocks remote push.
              </p>
              {selectedWorktree ? (
                <div className="space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/40 p-3">
                  <div className="font-mono text-xs text-vp-text">
                    {selectedWorktree.branch} · {selectedWorktree.runId}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onInspectDiff(selectedWorktree.runId)}
                      className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium"
                    >
                      Inspect diff
                    </button>
                    <button
                      type="button"
                      disabled={busy || lockdownActive}
                      onClick={() => onRemoveWorktree(selectedWorktree.runId)}
                      className="cursor-pointer rounded-lg border border-vp-block/40 px-3 py-1.5 text-[10px] text-vp-block disabled:opacity-50"
                    >
                      Remove worktree
                    </button>
                    <button
                      type="button"
                      disabled={busy || lockdownActive}
                      onClick={() => onRemotePush(selectedWorktree.runId)}
                      className="cursor-pointer rounded-lg border border-vp-electric/40 bg-vp-electric/10 px-3 py-1.5 text-[10px] font-medium text-vp-electric disabled:opacity-50"
                    >
                      Request remote push
                    </button>
                  </div>
                  {pushNotice ? (
                    <p data-vcs-push-result="notice" className="text-xs text-vp-muted">
                      {pushNotice}
                    </p>
                  ) : null}
                  {diff && diff.runId === selectedWorktree.runId ? (
                    <pre
                      data-worktree-diff="unified"
                      className="max-h-80 overflow-auto rounded-lg border border-vp-border/60 bg-vp-void/70 p-3 font-mono text-[10px] leading-5 text-vp-text"
                    >
                      {diff.unifiedDiff || diff.status || "(no textual diff)"}
                    </pre>
                  ) : (
                    <p className="text-xs text-vp-muted">
                      Inspect the unified diff before approving a remote push.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-vp-muted">Select a worktree to inspect its diff.</p>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
