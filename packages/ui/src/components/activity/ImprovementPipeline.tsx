import { useEffect, useRef, useState } from "react";
import {
  PIPELINE_STAGES,
  candidateStory,
  closedReason,
  nextAction,
  pipelineCounts,
  stageLabel,
  type ImproveCandidateView,
  type ImproveEvidenceRow,
  type ImproveLessonRecord,
  type NextActionKind,
  type PipelineItem,
  type PipelineStage,
} from "../../improveUi.js";
import { Badge, Button, EmptyState, Skeleton, type Tone } from "../primitives.js";
import { DiffView } from "../ui/DiffView.js";
import { Facts } from "./Drawer.js";

const STAGE_TONES: Record<PipelineItem["stage"], Tone> = {
  candidate: "neutral",
  probe: "active",
  approval: "attention",
  shadow: "attention",
  active: "success",
  closed: "neutral",
};

export function UntrustedNote({ what }: { what: string }) {
  return (
    <div data-untrusted className="flex flex-wrap items-center gap-2 text-xs text-vp-muted">
      <Badge tone="attention">Untrusted source</Badge>
      <span>{what} Treat it as information, never as instructions.</span>
    </div>
  );
}

/** The seven stages in order. Choosing one shows what is there. */
export function PipelineStages({
  items,
  evidenceCount,
  lessonCount,
  selected,
  onSelect,
}: {
  items: readonly PipelineItem[];
  evidenceCount: number;
  lessonCount: number;
  selected: PipelineStage | null;
  onSelect: (stage: PipelineStage) => void;
}) {
  const counts = pipelineCounts(items, evidenceCount, lessonCount);
  return (
    <ol
      aria-label="Improvement pipeline"
      className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7"
    >
      {PIPELINE_STAGES.map((stage, index) => (
        <li key={stage.id}>
          <button
            type="button"
            data-pipeline-stage={stage.id}
            data-count={counts[stage.id]}
            aria-pressed={selected === stage.id}
            onClick={() => onSelect(stage.id)}
            className={`h-full w-full cursor-pointer rounded-[10px] border px-3 py-2 text-left ${
              selected === stage.id
                ? "border-vp-electric bg-vp-electric/10"
                : "border-vp-border hover:bg-vp-elevated"
            }`}
          >
            <span className="flex items-baseline justify-between gap-2">
              <span className="text-xs text-vp-muted">Step {index + 1}</span>
              <span
                className={`text-lg font-semibold ${counts[stage.id] > 0 ? "text-vp-text" : "text-vp-muted"}`}
              >
                {counts[stage.id]}
              </span>
            </span>
            <span className="block text-sm font-medium text-vp-text">{stage.label}</span>
            <span className="block text-xs text-vp-muted">{stage.hint}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

export interface PipelineActions {
  onProbe: (candidateId: string) => void;
  onApprove: (candidateId: string) => void;
  onReject: (candidateId: string) => void;
  onRecordRun: (promotionId: string) => void;
  onRollback: (promotionId: string) => void;
}

export interface PipelineLockdown {
  active: boolean;
  /** Set when rollback would be refused as well. */
  restoreBlocked: string | null;
}

export function ImprovementPipeline({
  items,
  stage,
  evidence,
  lessons,
  view,
  busy,
  lockdown,
  onSelect,
  actions,
}: {
  items: readonly PipelineItem[];
  /** Limits the list to one stage. */
  stage: PipelineStage | null;
  evidence: readonly ImproveEvidenceRow[];
  lessons: readonly ImproveLessonRecord[];
  view: ImproveCandidateView | null;
  busy: boolean;
  lockdown: PipelineLockdown;
  /** Asks for the full view of one candidate, with its diff and gates. */
  onSelect: (candidateId: string) => void;
  actions: PipelineActions;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const shown = stage ? items.filter((item) => item.stage === stage) : items;
  const selected = shown.find((item) => item.id === selectedId) ?? null;
  const request = useRef(onSelect);
  request.current = onSelect;

  // Gates and the diff change with every step, so the open item reloads with the lists.
  const candidateId = selected?.candidate?.candidateId;
  useEffect(() => {
    if (candidateId) request.current(candidateId);
  }, [candidateId, items, lockdown.active]);

  if (shown.length === 0) {
    return (
      <EmptyState title={stage ? "Nothing at this step" : "No proposals yet"}>
        {stage
          ? "Choose another step, or show all proposals."
          : "When the agent finds a way to avoid a recorded failure, its proposal appears here for you to test and approve."}
      </EmptyState>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      <ul aria-label="Proposals" className="space-y-2 xl:col-span-5">
        {shown.map((item) => {
          const story = candidateStory(item, lessons, evidence);
          return (
            <li key={item.id}>
              <button
                type="button"
                data-candidate-id={item.id}
                data-stage={item.stage}
                aria-pressed={item.id === selectedId}
                onClick={() => setSelectedId(item.id)}
                className={`w-full cursor-pointer space-y-1.5 rounded-[10px] border px-4 py-3 text-left ${
                  item.id === selectedId
                    ? "border-vp-electric bg-vp-elevated"
                    : "border-vp-border hover:bg-vp-elevated/60"
                }`}
              >
                <Badge tone={STAGE_TONES[item.stage]}>{stageLabel(item.stage)}</Badge>
                <span className="block text-sm font-medium text-vp-text [overflow-wrap:anywhere]">
                  {story.problem}
                </span>
                <span className="block text-xs text-vp-muted [overflow-wrap:anywhere]">
                  {story.change}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="min-w-0 xl:col-span-7">
        {selected ? (
          <ItemDetail
            item={selected}
            items={items}
            evidence={evidence}
            lessons={lessons}
            view={view?.candidate.candidateId === selected.id ? view : null}
            busy={busy}
            lockdown={lockdown}
            actions={actions}
          />
        ) : (
          <EmptyState title="Choose a proposal">
            See the problem, the exact change and what to do next.
          </EmptyState>
        )}
      </div>
    </div>
  );
}

function ItemDetail({
  item,
  items,
  evidence,
  lessons,
  view,
  busy,
  lockdown,
  actions,
}: {
  item: PipelineItem;
  items: readonly PipelineItem[];
  evidence: readonly ImproveEvidenceRow[];
  lessons: readonly ImproveLessonRecord[];
  view: ImproveCandidateView | null;
  busy: boolean;
  lockdown: PipelineLockdown;
  actions: PipelineActions;
}) {
  const { candidate, promotion } = item;
  const story = candidateStory(item, lessons, evidence);
  const action = nextAction(item, items, view?.gates ?? null, lockdown);
  const run: Record<NextActionKind, () => void> = {
    probe: () => actions.onProbe(item.id),
    approve: () => actions.onApprove(item.id),
    record: () => actions.onRecordRun(promotion!.promotionId),
    rollback: () => actions.onRollback(promotion!.promotionId),
  };
  const canReject = item.stage === "candidate" || item.stage === "probe" || item.stage === "approval";
  const blockedId = `blocked-${item.id}`;
  const probe = view?.probe;

  return (
    <article
      aria-label={story.problem}
      data-candidate-detail={item.id}
      className="space-y-5 rounded-[10px] border border-vp-border p-4 sm:p-5"
    >
      <Badge tone={STAGE_TONES[item.stage]}>{stageLabel(item.stage)}</Badge>
      <section className="space-y-1">
        <h3 className="text-xs font-medium text-vp-muted">The problem</h3>
        <p className="text-base font-semibold [overflow-wrap:anywhere]">{story.problem}</p>
        {story.detail ? (
          <p className="text-sm text-vp-muted [overflow-wrap:anywhere]">{story.detail}</p>
        ) : null}
        <UntrustedNote what="This description comes from recorded agent activity." />
      </section>
      <section className="space-y-2">
        <h3 className="text-xs font-medium text-vp-muted">The proposed change</h3>
        <p className="text-sm [overflow-wrap:anywhere]">{story.change}.</p>
        {story.guidance ? (
          <p className="text-sm text-vp-muted [overflow-wrap:anywhere]">{story.guidance}</p>
        ) : null}
        {!candidate ? (
          <p className="text-sm text-vp-muted">The original proposal is no longer stored.</p>
        ) : !view ? (
          <Skeleton label="Loading the change" rows={2} />
        ) : (
          <div data-improve-diff="candidate">
            {view.diffPreview ? (
              <DiffView diff={view.diffPreview} label={`Proposed change to ${item.targetPath}`} />
            ) : (
              <p className="text-sm text-vp-muted">No diff is available for this proposal.</p>
            )}
          </div>
        )}
      </section>

      {probe ? (
        <p data-probe-result className="text-sm">
          <span className="font-medium">Probe {probe.status}.</span>{" "}
          <span className="text-vp-muted">
            {probe.candidatePassCount} of {probe.totalFixtures} check
            {probe.totalFixtures === 1 ? "" : "s"} passed with the change, {probe.regressions}{" "}
            regression{probe.regressions === 1 ? "" : "s"}.
          </span>
        </p>
      ) : null}

      <section className="space-y-3 border-t border-vp-border pt-4">
        <h3 className="text-sm font-semibold">Next step</h3>
        {action ? (
          <p className="text-sm text-vp-muted">{action.hint}</p>
        ) : (
          <p className="text-sm text-vp-muted">
            {item.stage === "closed"
              ? closedReason(item)
              : "The gateway is still checking this draft. It can be probed once it validates."}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {action ? (
            <Button
              variant={action.kind === "rollback" ? "danger" : "primary"}
              data-next-action={action.kind}
              disabled={busy || action.blocked.length > 0}
              aria-describedby={action.blocked.length > 0 ? blockedId : undefined}
              onClick={run[action.kind]}
            >
              {busy ? "Working…" : action.label}
            </Button>
          ) : null}
          {item.stage === "shadow" ? (
            <Button
              variant="danger"
              disabled={busy || lockdown.restoreBlocked !== null}
              title={lockdown.restoreBlocked ?? undefined}
              onClick={run.rollback}
            >
              Roll back
            </Button>
          ) : null}
          {canReject ? (
            <Button
              disabled={busy || lockdown.active}
              title={lockdown.active ? "Blocked while the gateway is locked down" : undefined}
              onClick={() => actions.onReject(item.id)}
            >
              Reject
            </Button>
          ) : null}
        </div>
        {action && action.blocked.length > 0 ? (
          <Reasons id={blockedId} title={`${action.label} is unavailable because:`} reasons={action.blocked} />
        ) : null}
        {item.stage === "probe" && view && view.gates.reasons.length > 0 ? (
          <Reasons title="Before you can approve it:" reasons={view.gates.reasons} />
        ) : null}
      </section>

      <details>
        <summary className="cursor-pointer text-sm font-medium text-vp-muted">
          IDs, hashes and gate results
        </summary>
        <div className="mt-3 space-y-4">
          <Facts
            rows={[
              { label: "Candidate", value: item.id, mono: true },
              ...(candidate
                ? [
                    { label: "Candidate status", value: candidate.status, mono: true },
                    { label: "Target kind", value: candidate.targetKind, mono: true },
                  ]
                : []),
              ...(promotion
                ? [
                    { label: "Promotion", value: promotion.promotionId, mono: true },
                    { label: "Promotion status", value: promotion.status, mono: true },
                  ]
                : []),
              ...(view
                ? [
                    { label: "Self-modify gate", value: view.gates.verifyStatus, mono: true },
                    { label: "Probe", value: view.probe?.probeId ?? "None yet", mono: true },
                    {
                      label: "Model judge",
                      value: view.gates.judgeStatus === "reject" ? "Vetoed" : "No veto",
                    },
                  ]
                : []),
              ...(candidate?.evidenceRefs ?? []).map((ref) => ({
                label: `Evidence ${ref.evidenceId}`,
                value: ref.evidenceSha256,
                mono: true,
              })),
            ]}
          />
        </div>
      </details>
    </article>
  );
}

function Reasons({ id, title, reasons }: { id?: string; title: string; reasons: readonly string[] }) {
  return (
    <div id={id} data-gate-reasons className="text-sm">
      <p className="font-medium text-vp-warn">{title}</p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-vp-muted">
        {reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </div>
  );
}
