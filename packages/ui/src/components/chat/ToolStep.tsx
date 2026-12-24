import { useState } from "react";
import type { ToolStep as ToolStepData, ToolStepState } from "../../chatStore.js";
import { stepDuration, stepStatus, toolPhrase } from "../../chatFormat.js";
import { blockedCapability } from "../../approvalPreview.js";
import { capabilityHref } from "../../router.js";
import type { ApprovalRecord } from "../../types.js";
import { ApprovalCard } from "../approvals/ApprovalCard.js";
import { IconAlert, IconCheck, IconLock, IconX } from "../icons.js";
import { Badge, Button, type Tone } from "../primitives.js";

export const STEP_TONES: Record<ToolStepState, Tone> = {
  running: "active",
  waiting: "attention",
  completed: "neutral",
  failed: "danger",
  blocked: "danger",
  cancelled: "neutral",
};

function StepIcon({ state }: { state: ToolStepState }) {
  switch (state) {
    case "running":
      return <span className="vp-run-indicator mx-1 h-2 w-2 rounded-full" />;
    case "waiting":
      return <IconAlert className="h-4 w-4 text-vp-warn" />;
    case "completed":
      return <IconCheck className="h-4 w-4 text-vp-muted" />;
    case "blocked":
      return <IconLock className="h-4 w-4 text-vp-block" />;
    case "failed":
      return <IconX className="h-4 w-4 text-vp-block" />;
    case "cancelled":
      return <IconX className="h-4 w-4 text-vp-muted" />;
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

function argText(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

/** Opens the control that governs a blocked tool. It never changes the setting. */
export function PermissionLink({
  blocked,
}: {
  blocked: { toolName: string; reason?: string; capability?: string };
}) {
  const capability = blockedCapability(blocked);
  if (!capability) return null;
  return (
    <a
      href={capabilityHref(capability)}
      data-permission-link={capability}
      className="text-vp-electric underline"
    >
      Review <span className="font-mono">{capability}</span> in Settings
    </a>
  );
}

/** Arguments, policy detail and output of one step. Also used by the inspector. */
export function StepDetails({ step }: { step: ToolStepData }) {
  const args = Object.entries(step.args);
  const capability = blockedCapability(step);
  const block =
    "vp-scroll max-h-60 overflow-auto rounded-md bg-vp-void p-2 font-mono text-xs leading-5 whitespace-pre-wrap break-words";
  return (
    <dl className="space-y-3 text-xs text-vp-muted">
      <div>
        <dt className="font-semibold text-vp-text">Policy</dt>
        <dd className="mt-1 space-y-1 break-words">
          <p>
            <span className="font-mono">{step.toolName}</span>
            {capability ? (
              <>
                {" uses "}
                <span className="font-mono">{capability}</span>
              </>
            ) : null}
            {" · "}
            {stepStatus(step)}
          </p>
          <p>
            Started <time>{new Date(step.startedAt).toLocaleString()}</time>
            {step.endedAt && (
              <>
                {" "}
                · Finished <time>{new Date(step.endedAt).toLocaleString()}</time>
              </>
            )}
          </p>
          {step.approvalSummary ? <p>Asked: {step.approvalSummary}</p> : null}
          {step.reason ? <p className="text-vp-text">{step.reason}</p> : null}
          {step.code ? <p className="font-mono">{step.code}</p> : null}
        </dd>
      </div>
      {args.length > 0 ? (
        <div>
          <dt className="font-semibold text-vp-text">Arguments</dt>
          <dd className="mt-1 space-y-2">
            {args.map(([key, value]) => (
              <div key={key}>
                <div className="font-mono">{key}</div>
                <pre className={block}>{argText(value)}</pre>
              </div>
            ))}
          </dd>
        </div>
      ) : null}
      {step.error ? (
        <div>
          <dt className="font-semibold text-vp-block">Error</dt>
          <dd className="mt-1">
            <pre className={block}>{step.error}</pre>
          </dd>
        </div>
      ) : null}
      {step.output ? (
        <div>
          <dt className="font-semibold text-vp-text">Output</dt>
          <dd className="mt-1">
            <pre data-step-output className={block}>
              {step.output}
            </pre>
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

export function ToolStep({
  step,
  selected,
  approval,
  responding,
  onInspect,
  onRespond,
}: {
  step: ToolStepData;
  selected: boolean;
  /** The pending request this step is waiting for. */
  approval?: ApprovalRecord;
  responding: boolean;
  onInspect: () => void;
  onRespond: (approvalId: string, approved: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const { verb, target } = toolPhrase(step);
  const duration = stepDuration(step);

  return (
    <li
      data-tool-step={step.toolName}
      data-state={step.state}
      className={`min-w-0 rounded-[10px] border ${
        selected ? "border-vp-electric/50" : "border-vp-border"
      }`}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm"
      >
        <span aria-hidden="true" className="flex w-4 shrink-0 justify-center">
          <StepIcon state={step.state} />
        </span>
        <span className="min-w-0 truncate">
          {verb}
          {target ? <span className="font-mono text-xs"> {target}</span> : null}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-vp-muted">
          {step.state === "completed" ? (
            <span>{stepStatus(step)}</span>
          ) : (
            <Badge tone={STEP_TONES[step.state]}>{stepStatus(step)}</Badge>
          )}
          {duration ? <span>{duration}</span> : null}
          <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        </span>
      </button>
      {step.reason && !open && (step.state === "blocked" || step.state === "failed") ? (
        <p className="px-3 pb-2 pl-9 text-xs break-words text-vp-muted">{step.reason}</p>
      ) : null}
      {step.state === "blocked" ? (
        <p className="px-3 pb-2 pl-9 text-xs break-words">
          <PermissionLink blocked={step} />
        </p>
      ) : null}
      {step.state === "waiting" ? (
        <div className="px-2 pb-2 sm:px-3 sm:pb-3">
          {approval ? (
            <ApprovalCard
              inline
              approval={approval}
              responding={responding}
              onRespond={onRespond}
            />
          ) : (
            <a href="#/activity/approvals" className="text-xs text-vp-electric underline">
              Review this request in the approvals inbox
            </a>
          )}
        </div>
      ) : null}
      {open ? (
        <div className="border-t border-vp-border px-3 py-3">
          <StepDetails step={step} />
          <Button size="sm" className="mt-3" onClick={onInspect}>
            Open in inspector
          </Button>
        </div>
      ) : null}
    </li>
  );
}
