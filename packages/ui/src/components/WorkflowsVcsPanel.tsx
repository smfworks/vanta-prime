import { BotResourceLink } from "./bots/BotResourceLink.js";
import { useState } from "react";
import {
  gateStatus,
  missingWorkflowInputs,
  receiptInputSha256,
  receiptOutputSha256,
  shortHash,
  statusTone,
  worktreeStatus,
  type DiscoveredWorkflowShape,
  type WorkflowInputField,
  type WorkflowRunShape,
  type WorkflowValidationShape,
  type WorkflowsVcsTab,
  type WorktreeDiffShape,
  type WorktreeShape,
} from "../workflowsUi.js";
import { IconRefresh } from "./icons.js";
import { Button, Card, EmptyState, StatusBadge as SharedStatusBadge, Tabs } from "./primitives.js";
import { WorkflowInputFields } from "./WorkflowInputFields.js";

const TABS = [
  { id: "workflows", label: "Workflows" },
  { id: "worktrees", label: "Worktrees & Diff-First VCS" },
] as const;

/** Keeps the raw status readable by tests and styles, beside its words. */
function StatusBadge({ status }: { status: string }) {
  return (
    <span data-workflow-status={status}>
      <SharedStatusBadge status={status} tone={statusTone(status)} />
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
  inputFields,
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
  inputFields: WorkflowInputField[];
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
  const missing = missingWorkflowInputs(inputFields, inputsJson);
  const declaredCapabilities = validation?.ok ? (validation.workflow?.capabilities ?? []) : [];
  const budgetProfile = validation?.ok
    ? (validation.budget?.profile ?? validation.workflow?.budget.profile ?? "—")
    : "—";

  return (
    <Card
      id="workflows"
      title="Workflows & VCS"
      description="Repeatable steps with checks, run in an isolated copy of your repository when needed."
      actions={
        <Button size="sm" onClick={onRefresh}>
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </Button>
      }
    >
      <div className="space-y-4">
        {lockdownActive ? (
          <p
            data-workflows-lockdown="panel"
            className="rounded-[10px] border border-vp-block/40 bg-vp-block/10 px-3 py-2 text-xs text-vp-block"
          >
            Integrity lockdown is active. New workflow runs, mutating worktree operations, and
            remote push are blocked.
          </p>
        ) : null}

        <Tabs label="Workflows and VCS views" value={tab} tabs={TABS} onChange={setTab}>
          {tab === "workflows" ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Discovered workflows</h3>
                <BotResourceLink section="workflows" />
                {workflows.length === 0 ? (
                  <EmptyState title="No *.vanta.yaml files discovered" />
                ) : (
                  <ul className="space-y-2">
                    {workflows.map((workflow) => (
                      <li key={workflow.path}>
                        <button
                          type="button"
                          data-workflow-path={workflow.path}
                          onClick={() => onSelectWorkflow(workflow.path)}
                          className={`block w-full cursor-pointer rounded-[10px] border p-3.5 text-left [overflow-wrap:anywhere] ${
                            selectedWorkflow?.path === workflow.path
                              ? "border-vp-electric/40 bg-vp-electric/10"
                              : "border-vp-border"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-xs text-vp-text">
                              {workflow.name ?? workflow.path}
                            </span>
                            <StatusBadge status={workflow.valid ? "valid" : "invalid"} />
                          </div>
                          <div className="mt-1 font-mono text-xs text-vp-muted">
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
                <h3 className="text-sm font-semibold">Validation and run</h3>
                {selectedWorkflow ? (
                  <div className="space-y-3 rounded-[10px] border border-vp-border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-vp-text">
                        {selectedWorkflow.path}
                      </span>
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
                        <div className="text-xs text-vp-muted">Declared capabilities</div>
                        <p
                          data-workflow-capabilities="declared"
                          className="mt-1 font-mono text-xs text-vp-text"
                        >
                          {declaredCapabilities.length > 0
                            ? declaredCapabilities.join(", ")
                            : validation?.ok
                              ? "(none)"
                              : "Validate to inspect"}
                        </p>
                      </div>
                      <div>
                        <div className="text-xs text-vp-muted">Budget profile</div>
                        <p
                          data-workflow-budget="profile"
                          className="mt-1 font-mono text-xs text-vp-text"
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
                    <WorkflowInputFields
                      // Another workflow has other inputs, so start its fields fresh.
                      key={selectedWorkflow.path}
                      fields={inputFields}
                      json={inputsJson}
                      onJson={onInputsJson}
                    />
                    {missing.length > 0 ? (
                      <p role="status" className="text-xs text-vp-muted">
                        Still needed: {missing.join(", ")}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      <Button disabled={busy} onClick={onValidate}>
                        Validate
                      </Button>
                      <Button
                        variant="primary"
                        disabled={busy || lockdownActive || missing.length > 0}
                        onClick={onRun}
                      >
                        Run
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-vp-muted">Select a workflow to validate or run it.</p>
                )}
              </div>

              <div className="space-y-3 lg:col-span-2">
                <h3 className="text-sm font-semibold">Run history</h3>
                {runs.length === 0 ? (
                  <EmptyState title="No workflow runs yet" />
                ) : (
                  <div
                    role="region"
                    aria-label="Workflow runs"
                    tabIndex={0}
                    className="vp-scroll overflow-x-auto"
                  >
                    <table className="min-w-full text-left text-xs">
                      <thead className="text-xs text-vp-muted">
                        <tr>
                          <th scope="col" className="px-2 py-2">
                            Run
                          </th>
                          <th scope="col" className="px-2 py-2">
                            Workflow
                          </th>
                          <th scope="col" className="px-2 py-2">
                            State
                          </th>
                          <th scope="col" className="px-2 py-2">
                            Input hash
                          </th>
                          <th scope="col" className="px-2 py-2">
                            Output hash
                          </th>
                          <th scope="col" className="px-2 py-2">
                            Check
                          </th>
                          <th scope="col" className="px-2 py-2">
                            Actions
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {runs.map((run) => (
                          <tr
                            key={run.runId}
                            data-workflow-run={run.runId}
                            className="border-t border-vp-border"
                          >
                            <td className="px-2 py-2">
                              <button
                                type="button"
                                onClick={() => onSelectRun(run.runId)}
                                className="cursor-pointer font-mono text-xs text-vp-electric underline"
                              >
                                {run.runId}
                              </button>
                            </td>
                            <td className="px-2 py-2 font-mono text-xs">{run.workflowName}</td>
                            <td className="px-2 py-2">
                              <StatusBadge status={run.state} />
                            </td>
                            <td
                              className="px-2 py-2 font-mono text-xs"
                              data-receipt-input={run.runId}
                              title={receiptInputSha256(run)}
                            >
                              {shortHash(receiptInputSha256(run))}
                            </td>
                            <td
                              className="px-2 py-2 font-mono text-xs"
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
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={busy}
                                  aria-label={`Cancel run ${run.runId}`}
                                  onClick={() => onCancel(run.runId)}
                                >
                                  Cancel
                                </Button>
                              ) : (
                                <span className="text-xs text-vp-muted">—</span>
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
                    className="rounded-[10px] border border-vp-border p-3 font-mono text-xs text-vp-muted"
                  >
                    <div>receiptHash: {selectedRun.receipt?.receiptHash ?? "—"}</div>
                    <div>inputSha256: {receiptInputSha256(selectedRun)}</div>
                    <div>outputSha256: {receiptOutputSha256(selectedRun) ?? "—"}</div>
                    <div>gate: {gateStatus(selectedRun)}</div>
                    {selectedRun.error ? (
                      <div className="text-vp-block">{selectedRun.error}</div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Active run worktrees</h3>
                {worktreeError ? (
                  <p
                    data-worktree-error="list"
                    className="rounded-[10px] border border-vp-warn/40 bg-vp-warn/10 px-3 py-2 text-xs text-vp-warn"
                  >
                    {worktreeError}
                  </p>
                ) : null}
                {worktrees.length === 0 ? (
                  <EmptyState title="No active run worktrees" />
                ) : (
                  <ul className="space-y-2">
                    {worktrees.map((worktree) => (
                      <li key={worktree.runId}>
                        <button
                          type="button"
                          data-worktree-run={worktree.runId}
                          onClick={() => onSelectWorktree(worktree.runId)}
                          className={`block w-full cursor-pointer rounded-[10px] border p-3.5 text-left [overflow-wrap:anywhere] ${
                            selectedWorktree?.runId === worktree.runId
                              ? "border-vp-electric/40 bg-vp-electric/10"
                              : "border-vp-border"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-xs text-vp-text">{worktree.runId}</span>
                            <StatusBadge status={worktreeStatus(worktree, runs)} />
                          </div>
                          <div className="mt-1 font-mono text-xs text-vp-muted">
                            {worktree.branch}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Diff-first preview</h3>
                <p
                  data-vcs-push-policy="notice"
                  className="rounded-[10px] border border-vp-warn/40 bg-vp-warn/10 px-3 py-2 text-xs text-vp-warn"
                >
                  Remote push needs the Remote git push permission and your explicit human approval
                  of the exact diff shown. Integrity lockdown blocks it.
                </p>
                {selectedWorktree ? (
                  <div className="space-y-3 rounded-[10px] border border-vp-border p-3">
                    <div className="font-mono text-xs text-vp-text">
                      {selectedWorktree.branch} · {selectedWorktree.runId}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button disabled={busy} onClick={() => onInspectDiff(selectedWorktree.runId)}>
                        Inspect diff
                      </Button>
                      <Button
                        variant="danger"
                        disabled={busy || lockdownActive}
                        onClick={() => onRemoveWorktree(selectedWorktree.runId)}
                      >
                        Remove worktree
                      </Button>
                      <Button
                        disabled={busy || lockdownActive}
                        onClick={() => onRemotePush(selectedWorktree.runId)}
                      >
                        Request remote push
                      </Button>
                    </div>
                    {pushNotice ? (
                      <p data-vcs-push-result="notice" className="text-xs text-vp-muted">
                        {pushNotice}
                      </p>
                    ) : null}
                    {diff && diff.runId === selectedWorktree.runId ? (
                      <pre
                        data-worktree-diff="unified"
                        tabIndex={0}
                        aria-label="Unified diff"
                        className="vp-scroll max-h-80 overflow-auto rounded-md border border-vp-border p-3 font-mono text-xs leading-5 text-vp-text"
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
        </Tabs>
      </div>
    </Card>
  );
}
